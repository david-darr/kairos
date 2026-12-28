// Standalone offline UI checks: node scripts/studio-checks.cjs
// Uses the real shell, folder tab renderer, motion engine and chat renderer.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
if (!process.versions.electron) {
  const { spawnSync } = require('node:child_process');
  const binary = process.env.JARVIS_ELECTRON_BINARY || require('../electron/node_modules/electron');
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const result = spawnSync(binary, [__filename], { env, stdio: 'inherit', windowsHide: true, timeout: 420000 });
  if (result.error) console.error(result.error.message);
  process.exit(result.status ?? 1);
}
const { app, BrowserWindow, session } = require('electron');
const { exitAfterFlush } = require('./electron-exit.cjs');
const http = require('node:http');
const assert = require('node:assert/strict');
const fixtureState = { empty: false };
let failModels = false;   // the connections cannot be read: that is not 'none connected'
let noModels = false;    // no model connected: Studio's model button opens the guide
const { fixture, media } = require('../demo/fixtures.js')({ state: fixtureState });
const output = path.join(root, 'data/ui-review', 'studio-' + Date.now());
require('./run-isolation.cjs').sweepOldRuns(output);
const slots = require('./electron-slots.cjs');
const checkRingButtons = require('./usage-ring-buttons.cjs');
let heldSlot = null, slotBase = null, win, server;
const errors = [], outside = [], writes = [];
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const id = 'abcdef123456';
// Studio 2.4's new parts (tabs/studio/routes.py /features): Compare cuts on; drafts and the Shot plan turned on for their own step.
const features = { studio_drafts: false, studio_storyboard: false, studio_compare: true, delivery_digest: false };
// What a new Kairos ships with: every name that route answers, as demo/fixtures.js (core/host_features.py) has it.
const shipped = Object.fromEntries([...new Set(fs.readFileSync(path.join(root, 'tabs/studio/routes.py'), 'utf8').split('def features(')[1].split('return {')[0].match(/"[a-z0-9_]+"/g))]
  .map(name => [name.slice(1, -1), fixtureState.hostOn(name.slice(1, -1))]));
const drafts = {}, plans = {};
let stylesShown = null;                 // the styles of one step, in place of the two below
// Finished videos from chats (host feature studio_chat_videos): made-up films, one of them long in name and one from a bot.
const MARKUP = 'Bakery opening <img src=x onerror="window.__ran=1"><b>now</b>';   // a title comes from an answer: it is words, never markup
const films = { reads: 0, list: [
  { id: 'a'.repeat(24), title: 'The harbour at dawn, a slow walk along the whole quay with every boat named', chat: { id: 'chat-harbour', title: 'Harbour', agent_id: null, room_id: null, forge: false }, seconds: 42, at: 60 },
  { id: 'b'.repeat(24), title: MARKUP, chat: { id: 'chat-bakery', title: 'Bakery', agent_id: 'bot-baker', room_id: null, forge: false }, seconds: 75, at: 120 },
  { id: 'c'.repeat(24), title: 'An old film', chat: { id: 'chat-old', title: 'Old', agent_id: null, room_id: 'room-old', forge: false }, seconds: null, at: 40000000 }] };
const filmRow = (f, ready) => ({ id: f.id, title: f.title, filename: 'clip.webm', type: 'video/webm', url: '/generated-files/0123456789ab_clip.webm', bytes: 2621440,
  created: Date.now() / 1000 - f.at, seconds: ready ? f.seconds : null, picture: ready && f.seconds ? `/api/videos/finished/${f.id}/picture?v=1` : null, chat: f.chat });
const project = { id, owner: 'local', title: 'Spring season', look: 'sport', bpm: 120, fps: 30, aspects: ['16:9', '9:16', '1:1'],
  beats: [{ id: 'title', kind: 'title', text: 'Spring season is here', bars: 1 }, { id: 'message', kind: 'statement', text: 'Every kid plays', bars: 1 }, { id: 'end', kind: 'end', text: 'Find your team', bars: 1 }],
  music: { mood: 'energetic', volume: .7 }, version: 1, updated: Date.now() / 1000, created: Date.now() / 1000 };
const original = structuredClone(project), history = [structuredClone(project)], jobs = [], renders = [];
// A long video in chapters (Video Styles unit 4): a stopped render from before a restart, the plan gate, Resume, progress.
const longId = 'fedcba654321';
const say = n => ({ say: `Line ${n} of the long video, spoken over this beat.`, seconds: 4 });
const longProject = { id: longId, owner: 'local', title: 'The Moon', look: 'sport', bpm: 120, fps: 30, aspects: ['16:9'],
  beats: [1, 2, 3, 4, 5, 6].map(n => ({ id: `b${n}`, kind: 'statement', text: `Point ${n}`, bars: 1, ...say(n) })),
  chapters: [{ id: 'c1', title: 'Opening', start: 'b1' }, { id: 'c2', title: 'Phases', start: 'b3' }, { id: 'c3', title: 'Tides', start: 'b5' }],
  narration: { voice: 'af_heart', captions: true }, music: { mood: 'calm', volume: .5 }, version: 1, updated: Date.now() / 1000, created: Date.now() / 1000 };
const longChapters = state => longProject.chapters.map((c, i) => ({ id: c.id, title: c.title, frames: 240, done: state[i] === 'done' ? 240 : state[i] === 'rendering' ? 120 : 0, state: state[i] }));
let longPlan = 'none', longJob = null;
const longRenders = [];
// A Pack A scene video with narration (the inspector's scene form, the waveform lane, the caption guide).
const sceneId = 'aaaabbbbcccc', pipId = 'abcdefabcdef';
const pipSpec = { name: 'Pip', family: 'round', accessory: 'leaf', outline: 7,
  proportions: { head: .42, body_width: .62, limb_length: .26, limb_width: .055, eye_size: .036 },
  palette: { body: '#f4a259', body_shade: '#e0843d', head: '#f7c08a', limb: '#5b4a6b', eye: '#231b2e', mouth: '#8c3b4a', outline: '#2e2438', accent: '#7cc6a4', cheek: '#f08a8a' },
  parts: ['head', 'body', 'arm_left', 'arm_right', 'leg_left', 'leg_right'], views: ['front', 'three_quarter', 'side', 'back'],
  expressions: ['neutral', 'happy', 'surprised', 'worried', 'thinking'], mouths: ['rest', 'A', 'E', 'O', 'MBP', 'FV'] };
const sceneProject = { id: sceneId, owner: 'local', title: 'Why the sky is blue', look: 'sport', bpm: 120, fps: 30, aspects: ['16:9'], palette: 'dawn',
  cast: [{ character: pipId, version: 1 }, { character: 'cccccccccccc', version: 1 }], narration: { voice: 'af_heart', captions: true },
  beats: [{ id: 's1', kind: 'scene', text: 'Look up', bars: 1, say: 'Look up on a clear day.', seconds: 2.9,
    spoken: { key: '0123456789abcdef', seconds: 2.2, parts: [[.25, 2.45, 'Look up on a clear day.']] },
    scene: { setting: 'meadow', shot: 'medium', cast: [{ character: pipId, x: .5, view: 'front', expression: 'neutral', action: 'idle', facing: 'right', speaking: false }], props: [] } },
  { id: 's2', kind: 'statement', text: 'Light scatters', bars: 2 },
  { id: 's3', kind: 'stage', text: 'In 3D', bars: 2, stage: { set: 'lavender', shot: 'medium', pedestal: false, cast: [{ character: 'cccccccccccc', x: 0, expression: 'neutral', action: 'idle', facing: 'camera', speaking: false }], people: { count: 0, seed: 0 }, props: [], labels: [] } }],
  music: { mood: 'calm', volume: .5 }, version: 1, updated: Date.now() / 1000, created: Date.now() / 1000 };
const characters = { characters: [{ id: pipId, name: 'Pip', family: 'round', approved_version: 1, versions: [{ version: 1, status: 'approved' }] },
  { id: 'bbbbbbbbbbbb', name: 'Bo', family: 'square', approved_version: null, versions: [{ version: 1, status: 'draft' }] },
  { id: 'cccccccccccc', name: 'Pip 3D', family: 'round', approved_version: 1, versions: [{ version: 1, status: 'approved' }] },
  { id: 'dddddddddddd', name: 'Pip Block', family: 'round', approved_version: 1, versions: [{ version: 1, status: 'approved' }] },
  { id: 'eeeeeeeeeeee', name: 'Rook', family: 'square', approved_version: 1, versions: [{ version: 1, status: 'approved' }] },
  { id: 'ffffffffffff', name: 'Fenn', family: 'round', approved_version: 1, versions: [{ version: 1, status: 'approved' }] }], pending: [] };
const tokens = { '--ds-bg': '#101418', '--ds-surface': '#1b2129', '--ds-text': '#ffffff', '--ds-text-dim': '#b4bdc8', '--ds-accent': '#c6ff3d',
  '--ds-accent-2': '#ff5a1f', '--ds-on-accent': '#101418', '--ds-font-display': 'Arial, sans-serif', '--ds-font-sans': 'Arial, sans-serif', '--ds-radius-m': '4px' };
let enabled = true;
const template = fs.readFileSync(path.join(root, 'static/motion/player.html'), 'utf8');
// Steps 3 and 4: a video for tracks and clips, a sound and an image it holds, and Ask Kairos's state (a stand-in for
// core/video_agent.py: an applied run, a dry run over five changes, undo, comments).
const trackId = 'cccc0000dddd', imageAsset = 'assets/' + 'e'.repeat(64) + '.png', soundAsset = 'assets/' + 'd'.repeat(64) + '.wav';
const trackProject = { id: trackId, owner: 'local', title: 'Layers', look: 'sport', bpm: 120, fps: 30, aspects: ['16:9'],
  beats: [{ id: 'l1', kind: 'title', text: 'Layers on top', bars: 2 }, { id: 'l2', kind: 'statement', text: 'Clips over beats', bars: 2 }, { id: 'l3', kind: 'end', text: 'See you soon', bars: 2 }],
  music: { mood: 'calm', volume: .6 }, version: 1, updated: Date.now() / 1000, created: Date.now() / 1000 };
const trackSounds = { [soundAsset]: { seconds: 2.5, title: 'Chime', rate: 40, peaks: Buffer.from(Array.from({ length: 100 }, (_, i) => Math.round(90 + 80 * Math.sin(i / 4)))).toString('base64') } };
// The audit-gap parts (static/js/studioGaps.js): a finished master with its report, set by the editor-v2 section below.
const gapRenders = [], gapDelivery = { file: '16-9-v1.mp4', kind: 'master', ok: true, status: 'delivered', checks: [{ id: 'decode', label: 'Plays through', ok: true, message: 'Every frame decodes.' }],
  passes: ['Every frame decodes.'], failures: [], made_with: { encoder: 'libx264', encoder_label: "this computer's processor (libx264)", renderer: '2d-engine', width: 1920, height: 1080 }, sheets: [], stills: [], not_checked: ['The audio was measured, not listened to.'] };
let slowAsk = null, cancelGate = null;
// The server's own words (routes/video_routes.py) and core/video_agent.py's for a proposal that would overwrite a newer edit.
const savedElsewhere = version => `This video changed since you opened it (it is now version ${version}). Your last change wasn't saved; the latest version is loaded, make the change again.`;
const overwrites = run => (run.changes || []).filter(c => c.type === 'beat' && run.before && JSON.stringify(run.before.beats.find(b => b.id === c.id)) !== JSON.stringify(trackProject.beats.find(b => b.id === c.id)))
  .map(c => `Changed beat ${c.id} (title "${trackProject.beats.find(b => b.id === c.id).text}"): text.`);
// Row 36: the preview-sound reads that asked for only the soloed clips.
const soloReads = [];
const review = { comments: [], runs: [], since: { since: null, changes: [] }, connection: 'Test model', dry_run_over: 5 };
// Step 7: a video file this video holds (its decoded frames stand in as the app icon) with its sound.
const videoSha = 'f'.repeat(64), trackMedia = { ['media/' + videoSha]: { seconds: 4, frames: 120, width: 192, height: 192, title: 'Waves', bytes: 2400000, audio: soundAsset, cut: false } };
const asks = [];
// Polish for 2.3.0: Pack C's voxel beat and Pack C classic's story beat in their own forms. The starter specs come from
// core/character_store.py so the preview draws the real blocky and block characters.
const packC = (() => {
  const python = [path.join(root, '.venv', 'Scripts', 'python.exe'), path.join(root, '.venv', 'bin', 'python')].find(p => fs.existsSync(p));
  const out = require('node:child_process').spawnSync(python, ['-c', "import json; from core import character_store as c; print(json.dumps({'voxel': c.starter_voxel('round'), 'rook': c.starter_block('square'), 'fenn': c.starter_block('round')}))"], { cwd: root, encoding: 'utf8', windowsHide: true });
  if (out.status !== 0) throw Error('Could not read the starter characters: ' + out.stderr);
  return JSON.parse(out.stdout);
})();
const voxId = 'aaaa1111bbbb', blockPip = 'dddddddddddd', rookId = 'eeeeeeeeeeee', fennId = 'ffffffffffff';
const PACK_C_SPECS = { [blockPip]: packC.voxel, [rookId]: packC.rook, [fennId]: packC.fenn };
// Stored as the server keeps them (defaults filled in), with fields the forms do not show (a face angle, a change some
// seconds after its word, a move, a leave, a prop colour) so opening the beats must not change a thing.
const voxelBeat = { id: 'v1', kind: 'voxel', text: 'Blocks', bars: 2, voxel: { world: 'cave', time: 'dusk', shot: 'medium', seed: 7,
  cast: [{ character: blockPip, x: -.2, expression: 'happy', action: 'wave', facing: 'camera', speaking: false }], people: { count: 1, seed: 3 },
  props: [{ kind: 'gem', x: .6, depth: .4 }], labels: [{ over: 'c0', text: '3.5%', sub: 'salt', at: .5 }] } };
const storyBeats = [
  { id: 'st1', kind: 'story', text: '', bars: 1, say: 'Help me, I am slipping off the edge!', speaker: rookId, gap: .3, flashback: false, seconds: 2.6,
    story: { place: 'cliff', seed: 4, time: 'day',
      cast: [{ character: rookId, x: 0, y: -1, pose: 'hang', mood: 'scared', face: 25, changes: [{ at: { word: 4, after: .2 }, mood: 'shocked' }] },
        { character: fennId, x: 3, y: 0, pose: 'idle', mood: 'neutral', face: 'c0', changes: [], move: { to: [1.5, 0], at: { word: 2 }, run: true }, leave: { at: { t: 2.2 } } }],
      shots: [{ shot: 'medium', on: 0, push: .3, shake: false }, { shot: 'close', on: 1, with: 0, at: { word: 3 }, push: .2, shake: true, side: 'left' }],
      fx: [{ kind: 'fall', at: { word: 6 }, on: 0, seconds: 1.4 }], props: [{ kind: 'crate', x: 4, y: 0, colour: '#e8434e' }],
      sfx: [{ kind: 'gasp', at: { word: 0 } }], keys: ['edge'] } },
  { id: 'st2', kind: 'story', text: '', bars: 1, hold: 1.2, flashback: true,
    story: { place: 'meadow', seed: 0, time: 'day', cast: [{ character: fennId, x: 0, y: 0, pose: 'think', mood: 'neutral', face: 'camera', changes: [] }],
      shots: [{ shot: 'wide', on: 0, push: .3, shake: false }], fx: [], props: [], sfx: [], keys: [] } }];
const voxProject = { id: voxId, owner: 'local', title: 'Blocks and stories', look: 'sport', bpm: 120, fps: 30, aspects: ['9:16'],
  cast: [{ character: blockPip, version: 1 }, { character: rookId, version: 1 }, { character: fennId, version: 1 }],
  beats: [voxelBeat, ...storyBeats], music: { mood: 'calm', volume: .5 }, version: 1, updated: Date.now() / 1000, created: Date.now() / 1000 };
const voxOriginal = structuredClone(voxProject);
// The Cinematic film pack (Studio Film and Video Upgrade plan, S3): two film shots, stored as the server keeps them.
const filmId = 'aaaa2222bbbb';
const filmBeats = [
  { id: 'f1', kind: 'shot', text: '', bars: 1, seconds: 4, shot: { seconds: 4, environment: 'mist', seed: 3, subject: { kind: 'hand', scale: 1 }, lighting: 'natural', into_next: 'dissolve', into_seconds: .8 } },
  { id: 'f2', kind: 'shot', text: 'KAIROS', bars: 1, seconds: 3, shot: { seconds: 3, environment: 'river', seed: 0, lighting: 'natural', into_next: 'cut', text_at: .5 } }];
const filmProject = { id: filmId, owner: 'local', title: 'Two shots', look: 'sport', bpm: 120, fps: 30, aspects: ['16:9'],
  beats: structuredClone(filmBeats), music: { mood: 'calm', volume: .5 }, version: 1, updated: Date.now() / 1000, created: Date.now() / 1000 };
// S7, the shot list: the eight-shot film (core/film_sample.py) and a 2.5D world video told by Kairos's role figures
// (scripts/world_sample.py, its first four beats), stored as the server keeps them. Flat people never appear.
const s7 = (() => {
  const python = [path.join(root, '.venv', 'Scripts', 'python.exe'), path.join(root, '.venv', 'bin', 'python')].find(p => fs.existsSync(p));
  const code = "import json, sys; sys.path.insert(0, 'scripts'); import world_sample as w; from core import film_sample as f; " +
    "print(json.dumps({'film': f.project('aaaa4444dddd'), 'roles': w.characters(), 'world': w.beats()[:4], 'options': w.project_options()}))";
  const out = require('node:child_process').spawnSync(python, ['-c', code], { cwd: root, encoding: 'utf8', windowsHide: true });
  if (out.status !== 0) throw Error('Could not read the S7 samples: ' + out.stderr);
  return JSON.parse(out.stdout);
})();
const reelId = 'aaaa4444dddd', worldId = 'aaaa5555eeee', roleIds = ['a1a1a1a1a1a1', 'b2b2b2b2b2b2', 'c3c3c3c3c3c3', 'd4d4d4d4d4d4'];
roleIds.forEach((rid, i) => { PACK_C_SPECS[rid] = s7.roles[i]; });
const reelProject = { ...s7.film, look: 'sport', owner: 'local', version: 1, updated: Date.now() / 1000, created: Date.now() / 1000 };
for (const beat of reelProject.beats) beat.seconds ??= beat.shot?.seconds ?? 2;
const worldBeats = s7.world.map(beat => ({ ...beat, bars: 2, seconds: 3.5, world: { ...beat.world, cast: beat.world.cast.map(m => ({ ...m, character: roleIds[m.character] })) } }));
const worldProject = { id: worldId, owner: 'local', title: 'How a crossroads became a town', bpm: 120, ...s7.options, look: 'sport', cast: roleIds.map(character => ({ character, version: 1 })),
  beats: worldBeats, version: 1, updated: Date.now() / 1000, created: Date.now() / 1000 };
// A shot's own video and the preview's sound (core/video_shots.py): made by job polls here, a real short tone for the sound.
const shotJobs = [], shotSegments = {}, twoJobs = {};
const toneWav = (() => {
  const rate = 8000, seconds = 90, n = rate * seconds, data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) data.writeInt16LE(Math.round(Math.sin(i / rate * 2 * Math.PI * 220) * 1200), i * 2);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + data.length, 4); head.write('WAVE', 8); head.write('fmt ', 12); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
})();
// The app page carries the exact Content-Security-Policy the backend sends for "/" (core/middleware.py), so the
// hashed three.js import map is checked in a real browser under the real policy.
const appPolicy = (() => {
  const python = [path.join(root, '.venv', 'Scripts', 'python.exe'), path.join(root, '.venv', 'bin', 'python')].find(p => fs.existsSync(p));
  const out = require('node:child_process').spawnSync(python, ['-c', "from core.middleware import content_security_policy; print(content_security_policy('/'))"], { cwd: root, encoding: 'utf8', windowsHide: true });
  if (out.status !== 0 || !out.stdout.includes("script-src 'self' 'sha256-")) throw Error('Could not read the app page policy: ' + out.stderr);
  return out.stdout.trim();
})();
const policyViolations = [];
const customTab = { id: 'studio', label: 'Studio', user_tab: false, format: 'folder', view_url: '/tab-files/studio/view.js', style_url: '/tab-files/studio/view.css', icon_svg: '<svg viewBox="0 0 24 24"><path d="M3 6h18v15H3z"/></svg>' };
function json(res, value, status = 200) { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); }
async function serve(req, res) {
  const url = new URL(req.url, 'http://localhost'), p = url.pathname;
  if (p === `/api/videos/${id}/player`) {
    res.setHeader('Content-Type', 'text/html');
    res.end(template.replace('<!--KD-TOKENS-->', `<style>:root{${Object.entries(tokens).map(([k, v]) => `${k}:${v}`).join(';')}}</style>`)
      .replace('<!--KD-PROJECT-->', `<script type="application/json" id="kd-project">${JSON.stringify(project)}</script>`)); return;
  }
  if (/^\/api\/videos\/[^/]+\/renders\/.+\.(mp4|webm|mov|gif)$/.test(p)) {
    // In parts, as the server sends a file (FileResponse): a player that has read enough lets its connection go. The browser has six for all pages.
    const film = fs.readFileSync(path.join(root, 'docs/media/kairos-ad.mp4')), range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || ''), head = { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', ETag: '"kairos-ad"' };
    if (!range) { res.writeHead(200, { ...head, 'Content-Length': film.length }); res.end(film); return; }
    const from = Number(range[1]), to = Math.min(range[2] ? Number(range[2]) : film.length - 1, film.length - 1);
    res.writeHead(206, { ...head, 'Content-Range': `bytes ${from}-${to}/${film.length}`, 'Content-Length': to - from + 1 }); res.end(film.subarray(from, to + 1)); return;
  }
  if (p === '/generated-files/0123456789ab_clip.webm') {     // the films' one sample clip
    const clip = media(new URL('/api/chat/artifacts/content?url=' + encodeURIComponent(p), 'http://sample'));
    res.writeHead(200, { 'Content-Type': clip.type }); return res.end(Buffer.from(clip.base64, 'base64'));
  }
  if (p.startsWith('/api/')) {
    let body = null;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      let raw = ''; for await (const chunk of req) raw += chunk;
      // A file upload (the Reference knob) is multipart: kept as a marker, not parsed.
      body = raw ? (() => { try { return JSON.parse(raw); } catch { return { multipart: true }; } })() : {};
      writes.push({ path: p, method: req.method, body });
    }
    if (p === '/api/system/custom-tabs') return json(res, enabled ? [customTab] : []);
    // S7: the shot list's routes (routes/video_routes.py) for every video here.
    const projectOf = v => [project, trackProject, longProject, sceneProject, voxProject, filmProject, reelProject, worldProject].find(x => x.id === v);
    const s7Route = /^\/api\/videos\/([a-f0-9]{12})\/(render-route|shots|preview-sound)(?:\/(.+))?$/.exec(p);
    if (s7Route) {
      const [, v, what, rest] = s7Route, proj = projectOf(v);
      if (what === 'render-route') {
        const a = url.searchParams.get('aspect') || proj.aspects[0], [w, h] = { '16:9': [1920, 1080], '9:16': [1080, 1920], '1:1': [1080, 1080] }[a];
        const three = proj.beats.some(b => ['shot', 'world', 'stage', 'voxel'].includes(b.kind)), x264 = { encoder: 'libx264', encoder_label: "this computer's processor (libx264)" };
        const drawn = three ? { renderer: 'threejs', renderer_label: 'three.js' } : { renderer: '2d', renderer_label: "Kairos's 2D engine" };
        return json(res, { fps: proj.fps || 30, three_d: three, ffmpeg: true, aspect: a, workprint: { width: w / 2, height: h / 2, ...drawn, supersampled: false, ...x264 },
          master: { width: w, height: h, ...drawn, supersampled: three, ...x264 }, blender: { stage_shots: false, installed: false, version: null, picked: false }, notes: [] });
      }
      // Row 21: a shot's test frames (drawn without saving) come from the shared fixtures.
      if (what === 'shots' && rest?.endsWith('/frames') && fixtureState.studioEditor) return json(res, fixture(url));
      if (what === 'shots' && !rest) return json(res, { aspect: url.searchParams.get('aspect'), shots: shotSegments[v] || {} });
      if (what === 'shots' && rest.endsWith('/render')) {
        const beat = decodeURIComponent(rest.split('/')[0]);
        const job = { id: 'shot' + (shotJobs.length + 1), video_id: v, aspect: body.aspect, version: proj.version, status: 'queued', kind: 'shot', mode: 'workprint', beat, polls: 0 };
        shotJobs.push(job); return json(res, job);
      }
      if (what === 'shots') { res.setHeader('Content-Type', 'video/mp4'); res.end(fs.readFileSync(path.join(root, 'docs/media/kairos-ad.mp4'))); return; }
      if (what === 'preview-sound' && !rest) {
        if (url.searchParams.get('solo') === 'true') soloReads.push(v);
        const key = `${v}-${proj.version}`, missing = proj.beats.filter(b => b.say && !b.spoken).map(b => b.id);
        return json(res, { url: `/api/videos/${v}/preview-sound/sound-${key}.wav`, key, seconds: 90, version: proj.version, missing, format: 'wav' });
      }
      res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': toneWav.length, 'Accept-Ranges': 'bytes' }); res.end(toneWav); return;
    }
    const shotJob = /^\/api\/video-jobs\/(shot\d+)$/.exec(p);
    if (shotJob) {
      const job = shotJobs.find(j => j.id === shotJob[1]);
      job.polls++;
      job.status = job.polls === 1 ? 'rendering 60/120' : job.polls === 2 ? 'encoding' : 'ready';
      if (job.status === 'ready') {
        const name = `${job.aspect.replace(':', '-')}-${job.beat}.mp4`;
        Object.assign(job, { file: name, seconds: 4 });
        (shotSegments[job.video_id] ||= {})[job.beat] = { key: 'k' + job.id, seconds: 4, frames: 120, made: Date.now() / 1000, encoder_label: "this computer's processor (libx264)",
          renderer: 'threejs', version: job.version, file: name, url: `/api/videos/${job.video_id}/shots/${name}?m=1`, current: true };
      }
      return json(res, job);
    }
    if (p === `/api/videos/${reelId}`) return json(res, req.method === 'PUT' ? Object.assign(reelProject, body, { version: reelProject.version + 1 }) : reelProject);
    if (p === `/api/videos/${worldId}`) return json(res, req.method === 'PUT' ? Object.assign(worldProject, body, { version: worldProject.version + 1 }) : worldProject);
    if (p === `/api/tab-studio/videos/${reelId}/resources` || p === `/api/tab-studio/videos/${worldId}/resources`) return json(res, { assets: [], renders: [], jobs: [], thumbnail: null });
    if (p === `/api/tab-studio/videos/${reelId}/waveform` || p === `/api/tab-studio/videos/${worldId}/waveform`) return json(res, { beats: {} });
    // As the server does (routes/video_routes.py): a save made from an older version is refused. Only in the step with two pages.
    if (p === `/api/videos/${trackId}` && req.method === 'PUT' && fixtureState.twoPages && body.version !== trackProject.version) return json(res, { detail: savedElsewhere(trackProject.version) }, 409);
    if (twoJobs[p.split('/')[3]] && p.startsWith('/api/video-jobs/')) return json(res, twoJobs[p.split('/')[3]]);
    // The step with two pages also presses Render: a job that is over at once, on the file that is there.
    if (p === `/api/videos/${trackId}/render` && fixtureState.twoPages) return json(res, twoJobs['two' + writes.length] = { id: 'two' + writes.length, video_id: trackId, aspect: body.aspect, mode: body.mode, version: trackProject.version, status: 'ready', file: '16-9-v1.mp4', seconds: 4, notes: [] });
    if (p === `/api/videos/${trackId}`) return json(res, req.method === 'PUT' ? Object.assign(trackProject, body, { version: trackProject.version + 1 }) : trackProject);
    if (p === `/api/tab-studio/videos/${trackId}/resources`) return json(res, { assets: [imageAsset], renders: gapRenders, jobs: fixtureState.goneJob ? [fixtureState.goneJob] : [], thumbnail: null,
      delivery: gapRenders.length ? { '16-9-v1.mp4': gapDelivery, ...(fixtureState.fileCuts?.checked ? { '9-16-v1.mp4': { ...gapDelivery, file: '9-16-v1.mp4' } } : {}) } : {} });
    if (p === '/api/video-jobs/gone') return fixtureState.goneJob?.known ? json(res, fixtureState.goneJob) : json(res, { detail: 'Render job not found.' }, 404);      // Kairos was restarted
    if (p === `/api/videos/${trackId}/assets/${imageAsset.slice(7)}`) { res.setHeader('Content-Type', 'image/png'); res.end(fs.readFileSync(path.join(root, 'static/img/app-192.png'))); return; }
    if (p === `/api/videos/${trackId}/audio`) return json(res, { sounds: trackSounds });
    if (p === `/api/videos/${trackId}/media`) return json(res, { media: trackMedia });
    if (p.startsWith(`/api/videos/${trackId}/assets/media/${videoSha}/`)) { res.setHeader('Content-Type', 'image/png'); res.end(fs.readFileSync(path.join(root, 'static/img/app-192.png'))); return; }
    if (/^\/api\/videos\/[a-f0-9]{12}\/media$/.test(p)) return json(res, { media: {} });
    if (p === `/api/videos/${sceneId}/narrate`) {
      // Narrating with a word style finds the line's word times (core/video_align.py): six words, aligned surely.
      sceneProject.beats[0].spoken = { ...sceneProject.beats[0].spoken, words: [[.3, .55], [.6, .8], [.85, 1.05], [1.1, 1.3], [1.35, 1.7], [1.75, 2.4]], align: { method: 'whisper.cpp base.en', confidence: 1 } };
      sceneProject.version++; return json(res, sceneProject);
    }
    if (p === `/api/videos/${trackId}/review`) return json(res, review);
    if (/^\/api\/videos\/[a-f0-9]{12}\/audio$/.test(p)) return json(res, { sounds: {} });
    if (/^\/api\/videos\/[a-f0-9]{12}\/review$/.test(p)) return json(res, { comments: [], runs: [], since: { since: null, changes: [] }, connection: 'Test model', dry_run_over: 5 });
    if (p === `/api/videos/${trackId}/comments`) {
      const c = { id: 'm' + (review.comments.length + 1), ...body, status: 'open', created: Date.now() / 1000 }; review.comments.push(c); return json(res, c);
    }
    if (p.startsWith(`/api/videos/${trackId}/comments/`)) {
      const cid = p.split('/').pop(), c = review.comments.find(x => x.id === cid);
      if (req.method === 'DELETE') { review.comments.splice(review.comments.indexOf(c), 1); return json(res, { ok: true }); }
      Object.assign(c, body); return json(res, c);
    }
    // Row 36: the short-source answer is saved by the server as a new version.
    if (p === `/api/videos/${trackId}/audio-edit/short`) return json(res, { version: trackProject.version + 1 });
    // Row 15: a running Ask the person cancels by its own run id; the held answer then says it was cancelled.
    const runCancel = new RegExp(`^/api/videos/${trackId}/agent/runs/(r[0-9a-f]{10})/cancel$`).exec(p);
    if (runCancel) {     // the run's own answer first, the cancel's last: each when the check lets it go
      if (cancelGate) { await cancelGate.run; slowAsk?.(runCancel[1]); await cancelGate.cancel; } else slowAsk?.(runCancel[1]);
      return json(res, { ok: true, run: runCancel[1] });
    }
    // Rows 42: the job drawer's cancel and retry (core/studio_jobs.py).
    const jobAct = /^\/api\/studio\/jobs\/([^/]+)\/(cancel|retry)$/.exec(p);
    if (jobAct && fixtureState.studioEditor) {
      const list = fixtureState.studioEditor.jobs, job = list.find(j => j.id === jobAct[1]);
      if (jobAct[2] === 'cancel') { job.state = 'cancelled'; return json(res, job); }
      const again = { ...job, id: job.id + 'b', state: 'queued', error: null, elapsed: 0, eta: null }; list.push(again);
      if (job.kind === 'create') {                  // a creation is planned again: the answer names its draft and the plan being made
        plans['retry-1'] = { request_id: 'retry-1', status: 'planning', at: Date.now() / 1000, kept: [], keep_from: null, base_version: project.version, reads: 0 };
        return json(res, { ...again, costs_provider_call: true, resume_from: 'queued', draft_id: Object.keys(drafts)[0], plan_request_id: 'retry-1' });
      }
      return json(res, { ...again, costs_provider_call: job.kind === 'create', resume_from: job.last_verified || 'queued' });
    }
    if (p === `/api/videos/${trackId}/agent/ask`) {
      if (/slow/.test(body.request)) {
        asks.push(body);
        const id = await new Promise(resolve => { slowAsk = resolve; });
        return json(res, { id, request: body.request, comments: [], reply: '', status: 'cancelled', changes: [], created: Date.now() / 1000 });
      }
      asks.push(body);
      const run = { id: 'r' + (review.runs.length + 1), request: body.request, comments: body.comments, reply: '', status: 'applied', created: Date.now() / 1000, before: structuredClone(trackProject) };
      if (/many/.test(body.request)) {
        run.status = 'pending'; run.reply = 'Six short points, one after another.';
        run.changes = Array.from({ length: 6 }, (_, i) => ({ item: `clip:p${i}`, type: 'clip', change: 'added', words: `Added clip p${i} (text "Point ${i + 1}") on Overlay 1 from 0:0${i}.0 to 0:0${i}.5.` }));
        if (/shorter title/.test(body.request)) run.changes[0] = { item: 'beat:l1', id: 'l1', type: 'beat', change: 'changed', words: 'Changed beat l1 (title "On top"): text.' };
      } else {
        const clip = trackProject.tracks?.flatMap(t => t.clips).find(c => c.kind === 'text');
        if (clip) clip.text = 'Welcome'; else trackProject.beats[1].text = 'Changed by Kairos';
        trackProject.version++;
        run.reply = 'Made the greeting warmer.';
        run.changes = [{ item: `clip:${clip?.id}`, type: 'clip', change: 'changed', words: `Changed clip ${clip?.id} (text "Welcome"): text.` }];
        run.after = structuredClone(trackProject);
        for (const c of review.comments) if (body.comments.includes(c.id)) c.status = 'resolved';
        review.since = { since: trackProject.version, changes: [] };
      }
      review.runs.unshift(run);
      const { before, after, ...out } = run; return json(res, out);
    }
    const runAction = new RegExp(`^/api/videos/${trackId}/agent/runs/(r\\d+)/(apply|discard|undo)$`).exec(p);
    if (runAction) {
      const run = review.runs.find(r => r.id === runAction[1]), action = runAction[2];
      const lost = action === 'apply' ? overwrites(run) : [];
      if (lost.length) return json(res, { detail: { message: `The video changed since Kairos proposed this, and the change would overwrite your newer edits: ${lost.join(' ')} Nothing was changed; ask again.`, state: 'stale_revision', action: 'compare' } }, 409);
      if (action === 'undo') { Object.assign(trackProject, structuredClone(run.before), { version: trackProject.version + 1 }); run.status = 'undone'; run.conflicts = []; }
      if (action === 'apply') { trackProject.beats[0].text = 'Six points'; trackProject.version++; run.status = 'applied'; }
      if (action === 'discard') run.status = 'discarded';
      const { before, after, ...out } = run;
      return json(res, action === 'discard' ? out : { run: out, project: trackProject });
    }
    if (p === `/api/videos/${longId}`) return json(res, req.method === 'PUT' ? Object.assign(longProject, body, { version: longProject.version + 1 }) : longProject);
    if (p === `/api/videos/${longId}/plan`) return json(res, { chaptered: true, status: longPlan, current: 'Chapter 1 at 0:00: Opening\n  00:00.0-00:04.0 b1 statement', current_hash: 'abc123def4567890abc12345' });
    if (p === `/api/videos/${longId}/plan/approve`) { longPlan = 'approved'; return json(res, { status: 'approved' }); }
    if (p === `/api/tab-studio/videos/${longId}/resources`) return json(res, { assets: [], renders: longRenders, jobs: longJob ? [longJob] : [], thumbnail: null,
      long_renders: longJob ? [] : [{ aspect: '16:9', status: 'interrupted', live: false, chapters: longChapters(['done', 'waiting', 'waiting']), fps: 41.5, frames_total: 720, resumable: true }],
      disk: { parts: 12582912, videos: 0, other: 0, total: 12582912 }, plan: { status: longPlan } });
    if (p === `/api/videos/${longId}/render`) {
      if (longPlan !== 'approved') return json(res, { detail: 'plan: The shot plan of this long video has not been sent to the person.' }, 422);
      longJob = { id: 'long1', kind: 'long', video_id: longId, aspect: body.aspect, status: 'rendering 360/720', chapters: longChapters(['done', 'rendering', 'waiting']),
        frames_done: 360, frames_total: 720, fps: 41.5, eta_seconds: 9, polls: 0, resumed: true, reused: 1 };
      return json(res, longJob);
    }
    // Check this file (core/video_delivery.check_existing): the long render here has no report, as one made before the checks.
    if (p === `/api/videos/${longId}/renders/16-9-v1.mp4/check`) {
      const checks = [{ id: 'decode', label: 'Plays through', ok: true, message: 'Every frame and all the sound decode without an error.' },
        { id: 'loudness', label: 'Loudness', ok: true, note: true, message: 'Loudness reads -19.0 LUFS against a target of -16. This clip is under 10 seconds, too short to measure loudness reliably, so this is a note, not a failure.' }];
      return json(res, { file: '16-9-v1.mp4', kind: 'master', ok: true, status: 'delivered', checks, passes: [checks[0].message], failures: [], notes: [checks[1].message], sheets: [], stills: [],
        audio_note: 'The audio was measured, not listened to.', not_checked: ['The audio was measured, not listened to.'] });
    }
    if (p === '/api/video-jobs/long1') {
      longJob.polls++;
      if (longJob.polls >= 2) {
        Object.assign(longJob, { status: 'ready', chapters: longChapters(['done', 'done', 'done']), frames_done: 720, eta_seconds: 0, file: '16-9-v1.mp4', render_seconds: 61, notes: [] });
        if (!longRenders.length) longRenders.push('16-9-v1.mp4', '16-9-v1.chapters.txt', 'sheet-16-9.png', 'soundtrack.wav');
      }
      return json(res, longJob);
    }
    if (p === `/api/videos/${sceneId}`) return json(res, req.method === 'PUT' ? Object.assign(sceneProject, body, { version: sceneProject.version + 1 }) : sceneProject);
    if (p === `/api/videos/${voxId}`) return json(res, req.method === 'PUT' ? Object.assign(voxProject, body, { version: voxProject.version + 1 }) : voxProject);
    if (p === `/api/videos/${filmId}`) return json(res, req.method === 'PUT' ? Object.assign(filmProject, body, { version: filmProject.version + 1 }) : filmProject);
    if (p === `/api/tab-studio/videos/${filmId}/resources`) return json(res, { assets: [], renders: [], jobs: [], thumbnail: null });
    if (p === `/api/tab-studio/videos/${filmId}/waveform`) return json(res, { beats: {} });
    if (p === `/api/tab-studio/videos/${voxId}/resources`) return json(res, { assets: [], renders: [], jobs: [], thumbnail: null });
    if (p === `/api/tab-studio/videos/${voxId}/waveform`) return json(res, { beats: {} });
    const packCSpec = /^\/api\/characters\/([a-f0-9]{12})\/versions\/1$/.exec(p);
    if (packCSpec && PACK_C_SPECS[packCSpec[1]]) return json(res, { version: 1, status: 'approved', spec: PACK_C_SPECS[packCSpec[1]] });
    if (p === `/api/tab-studio/videos/${sceneId}/resources`) return json(res, { assets: [], renders: [], jobs: [], thumbnail: null });
    if (p === `/api/tab-studio/videos/${sceneId}/waveform`) return json(res, { beats: { s1: { key: '0123456789abcdef', rate: 40, offset: .25, peaks: Array.from({ length: 88 }, (_, i) => Math.round(120 + 100 * Math.sin(i / 3))) } } });
    if (p === '/api/characters') return json(res, characters);
    if (p === `/api/characters/${pipId}/versions/1`) return json(res, { version: 1, status: 'approved', spec: pipSpec });
    if (p === '/api/characters/cccccccccccc/versions/1') return json(res, { version: 1, status: 'approved', spec: { ...pipSpec, name: 'Pip 3D', form: '3d' } });
    if (p === '/api/video-renderers') return json(res, { threejs: { supported: true }, blender: { supported: false, version: null, message: 'Blender is not installed on this computer.' } });
    if (p === '/api/characters/bbbbbbbbbbbb/versions/1') return json(res, { version: 1, status: 'draft', spec: { ...pipSpec, name: 'Bo', family: 'square', accessory: 'antenna',
      palette: { ...pipSpec.palette, body: '#4fb3bf', body_shade: '#3a919c', head: '#a9dde3' } } });
    if (p === '/api/tab-studio/looks') return json(res, { default: 'sport', looks: [{ id: 'sport', name: 'Sport' }] });
    // Studio 2.4: which new parts this Kairos has on (tabs/studio/routes.py /features). Compare cuts is on here.
    if (p === '/api/tab-studio/features') return json(res, features);
    // Drafts and the Shot plan (tabs/studio/drafts.py, core/video_storyboard.py): a draft saved by revision, started into
    // this project, planned (planning, then proposed on the next read), planned again keeping shots, and used.
    if (p === '/api/tab-studio/capabilities' && failModels) { res.writeHead(503, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ detail: 'busy' })); }
    if (p === '/api/tab-studio/capabilities') return json(res, { connections: noModels ? [] : [{ id: 'c1', name: 'Test model', model: 'test-model-1', kind: 'claude_cli',
      tasks: { plan_and_edit: { supported: true }, frame_review: { supported: false } } }] });
    const draftRoute = /^\/api\/tab-studio\/drafts\/([A-Za-z0-9_-]+)(?:\/(start|plan)|\/plans\/([A-Za-z0-9_-]+)(\/apply)?)?$/.exec(p);
    if (draftRoute) {
      const [, did, action, rid, apply] = draftRoute, draft = drafts[did];
      if (!action && !rid) {
        if (req.method !== 'PUT') return draft ? json(res, draft) : json(res, { detail: 'No such draft.' }, 404);
        if ((draft?.revision || 0) !== body.expected_revision) return json(res, { detail: { message: 'This draft changed in another window.', current: draft } }, 409);
        const { expected_revision, ...rest } = body;
        return json(res, drafts[did] = { ...draft, ...rest, id: did, revision: (draft?.revision || 0) + 1 });
      }
      if (action === 'start') { draft.video_id = id; return json(res, { video_id: id, session_id: 's1', note: null }); }
      if (action === 'plan') return json(res, plans[body.request_id] = { request_id: body.request_id, status: 'planning', at: Date.now() / 1000,
        kept: body.keep || [], keep_from: body.keep_from || null, base_version: project.version, reads: 0 });
      const record = plans[rid];
      if (!record) return json(res, { detail: 'No such plan.' }, 404);
      if (apply) { if (record.base_version !== project.version) return json(res, { detail: { message: 'The project changed.', current_version: project.version } }, 409);
        Object.assign(record, { status: 'applied', applied_version: ++project.version }); return json(res, record); }
      if (record.status === 'planning' && ++record.reads >= 1) {
        const shots = [{ id: 'p1', kind: 'title', text: 'Spring season' }, { id: 'p2', kind: 'statement', text: 'Every Saturday at nine' }, { id: 'p3', kind: 'end', text: 'See you there' }];
        Object.assign(record, { status: 'proposed', shots: shots.map(x => record.kept.includes(x.id) ? { ...x, locked: true } : x), beats: shots.map(x => ({ ...x, bars: 2 })),
          warnings: ['The plan runs 12 s of the 28 s target.'], question: null, seconds: 12 });
      }
      return json(res, record);
    }
    // The Studio home's knobs (2.4.0): one saved style and one built in, a new style made from a brief, the model's effort
    // levels from its catalog, and a reference file uploaded as a chat attachment.
    if (p === '/api/style-packs' && req.method === 'POST') return json(res, { id: 'pk9', name: body.name || 'New look', approved_version: null, versions: [{ version: 1, status: 'draft' }] });
    if (p === '/api/style-packs' && stylesShown) return json(res, stylesShown);
    if (p === '/api/style-packs') return json(res, { packs: [{ id: 'pk1', name: 'Saturday league', approved_version: 2, versions: [{ version: 2, status: 'approved' }], swatch: ['#ffd9b8', '#fff1df'] }],
      built_in: [{ id: 'flat-2d', name: 'Flat 2D', swatch: ['#9fd6c6', '#2f6a63'] }] });
    if (p === '/api/models/c1/catalog') return json(res, [{ id: 'test-model-1', display_name: 'Test Model 1', default_effort: 'medium',
      supported_efforts: [{ effort: 'low' }, { effort: 'medium' }, { effort: 'high' }] }]);
    if (p === '/api/chat/attachments') return json(res, { id: 'a1b2c3d4e5f6', filename: 'sample-clip.mp4', size: 18 });
    // Compare cuts (core/video_compare.py): the saved cut and the proposal, each changed moment drawn in both.
    const compareRun = new RegExp(`^/api/videos/${trackId}/agent/runs/(r\\d+)/compare$`).exec(p);
    if (compareRun) {
      const picture = fs.readFileSync(path.join(root, 'static/img/app-192.png')).toString('base64');
      const lost = overwrites(review.runs.find(r => r.id === compareRun[1]) || {});
      return json(res, { run: compareRun[1], version: trackProject.version, aspect: url.searchParams.get('aspect') || '16:9',
        pairs: [{ id: 'l1', kind: 'shot', before: 1, after: 1, before_frame: picture, after_frame: picture },
          { id: 'p0', kind: 'clip', before: null, after: .25, before_frame: null, after_frame: picture },
          { id: 'film', kind: 'film', before: 3, after: 3.5, before_frame: picture, after_frame: picture }],
        seconds: { before: 6, after: 6.5 }, changes: ['Added clip p0 (text "Point 1") on Overlay 1 from 0:00.0 to 0:00.5.'], notes: lost.length ? [`Apply would refuse this now: ${lost.join(' ')} Ask again.`] : [], would_apply: !lost.length });
    }
    if (p === '/api/tab-studio/tokens/sport') return json(res, { variables: tokens, font_css: '' });
    if (p === '/api/videos/ffmpeg') return json(res, { found: false, message: 'Video needs FFmpeg. Windows: `winget install --id Gyan.FFmpeg -e`. Kairos never installs it for you.' });
    if (p === '/api/videos') return json(res, req.method === 'POST' ? Object.assign(project, body) : [project]);
    if (p === '/api/videos/finished' && features.studio_chat_videos) { const ready = films.reads++ > 0; return json(res, { videos: films.list.map(f => filmRow(f, ready)), pending: !ready }); }
    if (/^\/api\/videos\/finished\/[a-f0-9]{24}\/picture$/.test(p)) { res.setHeader('Content-Type', 'image/webp'); res.end(fs.readFileSync(path.join(root, 'docs/img/hero-figure.webp'))); return; }
    if (p === `/api/tab-studio/videos/${id}/resources`) return json(res, { assets: [], renders, jobs, thumbnail: null });
    if (p === `/api/videos/${id}`) {
      if (req.method === 'PUT') {
        // As the server does (routes/video_routes.py): a save made from an older version is refused, Undo's included.
        if (body.version != null && body.version !== project.version) return json(res, { detail: savedElsewhere(project.version) }, 409);
        if (!body.title) return json(res, { detail: [{ loc: ['body', 'title'], msg: 'Title must not be empty.' }] }, 422);
        if (body.beats[0].text === 'invalid fixture') return json(res, { detail: 'beats[0].text: shorten this text.' }, 422);
        Object.assign(project, body, { version: project.version + 1, updated: Date.now() / 1000 });
        history.unshift(structuredClone(project));
      }
      return json(res, project);
    }
    if (p === `/api/videos/${id}/history`) return json(res, history);
    // Which cut a file shows (host feature studio_file_cuts): asked for only by its own step below.
    if (p === `/api/tab-studio/videos/${trackId}/cuts` && fixtureState.fileCuts) return json(res, fixtureState.fileCuts);
    if (p === `/api/videos/${trackId}/history`) return json(res, [{ version: trackProject.version, note: 'Saved' }, ...(fixtureState.fileCuts ? [1, 2].map(n => ({ version: trackProject.version - n, updated: Date.now() / 1000 - n * 3600 })) : [])]);
    // Screen recordings (host feature studio_screen_recordings, on as shipped): nothing recorded, and what the server always offers.
    if (p === `/api/videos/${trackId}/takes` && req.method === 'GET') return json(res, { takes: [], sources: [{ kind: 'demo', name: 'Kairos' }], plain: [{ do: 'open' }, { do: 'wait', seconds: 2 }, { do: 'scroll', by: 1 }, { do: 'wait', seconds: 1.5 }] });
    if (p.startsWith(`/api/videos/${id}/restore/`)) {
      const prior = history.find(p => p.version === Number(url.pathname.split('/').pop()));
      Object.assign(project, structuredClone(prior), { version: project.version + 1 }); return json(res, project);
    }
    if (p === `/api/videos/${id}/render`) {
      const job = { id: 'job' + (jobs.length + 1), video_id: id, aspect: body.aspect, mode: body.mode || 'master', status: 'rendering 0/180', polls: 0, ...(body.format && body.format !== 'mp4' ? { kind: 'export', format: body.format, status: 'rendering the MP4 first' } : {}) };
      jobs.push(job); return json(res, job);
    }
    // The look-and-fix loop (core/video_lookfix.py): its estimate, a job in the queue, and the run's findings page.
    if ((p === `/api/videos/${id}/lookfix` || p === `/api/videos/${trackId}/lookfix`) && req.method !== 'POST') return json(res, { estimate: { text: 'Up to 3 passes and a closing look: at most 4 looks by Claude Code, each with 3 pictures (about 11,000 tokens in). Included in the plan Claude Code is signed in with; no per-token bill.' }, runs: [] });
    if (p === `/api/videos/${trackId}/evidence`) return json(res, { records: [{ run_id: 'lrun1', aspect: '16:9', current: false, checks: [], findings: [] }] });   // one look, of an older render
    if (p === `/api/videos/${id}/lookfix`) {
      const job = { id: 'look' + (jobs.length + 1), video_id: id, aspect: body.aspect, kind: 'lookfix', mode: 'workprint', status: 'queued', polls: 0 };
      jobs.push(job); return json(res, job);
    }
    if (p === `/api/videos/${id}/lookfix/lrun1.md`) { res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8' }); return res.end('# Look and fix: Spring season\n\n## Pass 1\n'); }
    if (p.startsWith('/api/video-jobs/') && jobs.find(j => j.id === p.split('/')[3])?.kind === 'lookfix') {
      const job = jobs.find(j => j.id === p.split('/')[3]);
      if (p.endsWith('/cancel')) job.status = 'failed: cancelled';
      else if (!job.status.startsWith('failed:')) {
        job.polls++; job.run = 'lrun1';
        job.status = job.polls === 1 ? 'looking (pass 1 of 3)' : job.polls === 2 ? 'rendering 30/180' : 'ready';
        if (job.status === 'ready') Object.assign(job, { file: '16-9-w2.mp4', notes: ['Stopped after pass 2: nothing open matters.', 'Found 2 things by looking over 2 looks; changed 2 in 1 new version.'] });
      }
      return json(res, job);
    }
    if (p.startsWith('/api/video-jobs/')) {
      const job = jobs.find(j => j.id === p.split('/')[3]);
      if (p.endsWith('/cancel')) job.status = 'failed: cancelled';
      else if (!job.status.startsWith('failed:')) {
        job.polls++;
        job.status = job.polls === 1 ? (job.kind === 'export' ? `encoding ${job.format.toUpperCase()}` : 'rendering 90/180') : job.polls === 2 ? 'encoding' : 'ready';
        if (job.status === 'ready' && job.kind === 'export') {
          const slug = job.aspect.replace(':', '-'); Object.assign(job, { file: `${slug}-v1.${job.format}`, bytes: 1572864, seconds_spent: 4.2, notes: [] });
        } else if (job.status === 'ready') {
          const slug = job.aspect.replace(':', '-'), work = job.mode === 'workprint'; job.file = `${slug}-${work ? 'w' : 'v'}1.mp4`; job.notes = ['The end card stays still.'];
          // The delivery checks (core/video_delivery.py): the master passes, the workprint has one failed check.
          const base = `/api/videos/${id}/renders/${job.file}/delivery/`;
          const checks = [{ id: 'decode', label: 'Plays through', ok: true, message: 'Every frame and all the sound decode without an error.' },
            { id: 'av_length', label: 'Sound and picture length', ok: !work, message: work ? 'The sound runs 5.20 s and the picture 6.00 s: 0.80 s apart, and one frame (0.033 s) is the limit.' : 'Sound and picture are the same length (sound 6.00 s, picture 6.00 s).' }];
          job.delivered = work ? 'delivered with problems' : 'delivered';
          job.delivery = { file: job.file, kind: job.mode, ok: !work, status: job.delivered, checks, passes: checks.filter(c => c.ok).map(c => c.message), failures: checks.filter(c => !c.ok).map(c => c.message),
            made_with: { encoder: 'libx264', encoder_label: "this computer's processor (libx264)", renderer: '2d-engine', width: work ? 960 : 1920, height: work ? 540 : 1080 },
            sheets: [{ name: 'sheet-001.png', from: 0, to: 6, url: base + 'sheet-001.png' }],
            stills: [{ name: 'first.jpg', what: 'first frame', frame: 0, time: 0, url: base + 'first.jpg' },
              { name: 'join-001-before.jpg', what: 'before a join', join: 1, frame: 59, time: 1.967, before: 'title', after: 'message', url: base + 'join-001-before.jpg' },
              { name: 'join-001-after.jpg', what: 'after a join', join: 1, frame: 60, time: 2, before: 'title', after: 'message', url: base + 'join-001-after.jpg' }],
            audio_note: 'The audio was measured, not listened to.', not_checked: ['The audio was measured, not listened to.'] };
          if (!renders.includes(job.file)) renders.push(job.file, ...(work ? [] : [`sheet-${slug}.png`, 'soundtrack.wav']));
        }
      }
      return json(res, job);
    }
    // A delivery picture or a compare frame of a finished render: a flat picture stands in.
    if (/^\/api\/videos\/[a-f0-9]{12}\/renders\/[^/]+\/(delivery\/[^/]+|frame)$/.test(p)) {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' });
      return res.end('<svg xmlns="http://www.w3.org/2000/svg" width="480" height="270"><rect width="480" height="270" fill="#31506b"/></svg>');
    }
    if (p === '/api/tab-studio/chat') return json(res, { session_id: 's1' });
    if (p === '/api/chat/live/events') {  // The chat's live stream: an open, quiet event stream.
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      res.write(`data: ${JSON.stringify({ type: 'snapshot', sessions: [] })}\n\n`);
      return;
    }
    if (p === '/api/system/tabs') return json(res, [{ slug: 'studio', name: 'Studio', blurb: 'Make and edit videos', enabled, kind: 'prebuilt' }]);
    try { return json(res, fixture(url)); } catch (error) { errors.push(error.message); return json(res, { detail: 'Missing fixture: ' + p }, 404); }
  }
  const tabFile = /^\/tab-files\/studio\/(view\.js|view\.css)$/.exec(p);
  const file = tabFile ? path.join(root, 'tabs/studio', tabFile[1]) : path.resolve(root, p === '/' ? 'static/index.html' : '.' + decodeURIComponent(p));
  if (!tabFile && !file.startsWith(path.join(root, 'static') + path.sep)) { res.writeHead(404); res.end(); return; }
  if (p === '/') res.setHeader('Content-Security-Policy', appPolicy);
  try {
    res.setHeader('Content-Type', ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.jpg': 'image/jpeg', '.png': 'image/png' })[path.extname(file)] || 'application/octet-stream');
    res.end(fs.readFileSync(file));
  } catch { res.writeHead(404); res.end(); }
}
async function acquireLock() {
  // Started by run-electron-test.cjs or test_changed.py, which already hold the machine-wide lock (2026-12-08).
  if (process.env.JARVIS_ELECTRON_LOCK_HELD) return;
  // Run directly: one Electron test slot (scripts/electron-slots.cjs, 2026-12-10), the same slots the runner takes.
  slotBase = slots.lockBase();
  let waiting = [];
  for (let n = 0; n < 120; n++) {
    waiting = [];
    heldSlot = slots.tryTakeOne({ base: slotBase, suite: 'studio-checks', waiting });
    if (heldSlot) return;
    await pause(1000);
  }
  throw Error('Every Electron test slot is taken: ' + waiting.join('; '));
}
function cleanup() {
  if (win && !win.isDestroyed()) win.destroy();
  server?.close();
  if (heldSlot) { slots.releaseSlot(slotBase, heldSlot); heldSlot = null; }
}
app.setPath('userData', path.join(output, 'profile'));
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.whenReady().then(async () => {
  try {
    await acquireLock(); fs.mkdirSync(output, { recursive: true });
    server = http.createServer((req, res) => { serve(req, res).catch(error => { errors.push(error.stack); json(res, { detail: error.message }, 500); }); });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    session.defaultSession.webRequest.onBeforeRequest((details, cb) => {
      const allow = details.url.startsWith(base + '/') || details.url.startsWith('data:') || details.url.startsWith('blob:') || details.url === 'about:blank';
      if (!allow) outside.push(details.url); cb({ cancel: !allow });
    });
    win = new BrowserWindow({ width: 1440, height: 1000, show: false, useContentSize: true, webPreferences: { offscreen: true, contextIsolation: true, nodeIntegration: false } });
    const js = code => win.webContents.executeJavaScript(code);
    // Renderer errors go to the log, so a failed check says why.
    win.webContents.on('console-message', (...args) => { const e = args[0], level = e.level ?? args[1], message = e.message ?? args[2]; if (level === 'error' || level === 3) console.error('renderer: ' + message); });
    const wait = async (expression, tries = 300) => {
      for (let n = 0; n < tries; n++) { if (await js(expression)) return; await pause(50); }
      throw Error('Timed out: ' + expression);
    };
    const click = async text => { await js(`[...document.querySelectorAll('.studio-view button')].find(b=>b.textContent===${JSON.stringify(text)}).click()`); await pause(100); };
    const edit = async (label, value) => js(`(() => { const input=document.querySelector('[aria-label=${JSON.stringify(label)}]'); input.value=${JSON.stringify(value)}; input.dispatchEvent(new Event('input',{bubbles:true})); })()`);
    const capture = async name => { await pause(150); fs.writeFileSync(path.join(output, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
    const noOverflow = async () => assert.equal(await js("document.documentElement.scrollWidth > innerWidth + 2 || [...document.querySelectorAll('.studio-view')].some(n=>n.scrollWidth>n.clientWidth+2)"), false, 'No sideways scroll');
    const labels = async () => assert.deepEqual(await js(`(() => {
      return [...document.querySelectorAll('.studio-view button,.studio-view input,.studio-view textarea,.studio-view select')].filter(n => {
        if(n.getAttribute('aria-label') || n.textContent.trim() || n.labels?.length) return false;
        return true;
      }).map(n=>n.outerHTML);
    })()`), [], 'Every control has a label');
    // Real input through DevTools: an offscreen window does not get native mouse or keyboard input reliably.
    const debug = win.webContents.debugger;
    const devtools = async () => { if (!debug.isAttached()) debug.attach('1.3'); await debug.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true }); };
    const MODS = { alt: 1, ctrl: 2, meta: 4, shift: 8 };
    const KEYS = { ' ': ['Space', 32], ArrowLeft: ['ArrowLeft', 37], ArrowRight: ['ArrowRight', 39], ArrowUp: ['ArrowUp', 38], ArrowDown: ['ArrowDown', 40],
      Home: ['Home', 36], End: ['End', 35], Delete: ['Delete', 46], Backspace: ['Backspace', 8], Escape: ['Escape', 27], '=': ['Equal', 187], '-': ['Minus', 189], '\\': ['Backslash', 220], '?': ['Slash', 191] };
    const press = async (key, ...mods) => {
      const [code, vk] = KEYS[key] || ['Key' + key.toUpperCase(), key.toUpperCase().charCodeAt(0)];
      const modifiers = mods.reduce((n, m) => n | MODS[m], 0), text = key.length === 1 && !(modifiers & 7) ? key : undefined;
      await debug.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, modifiers, ...(text ? { text } : {}) });
      await debug.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers });
      await pause(80);
    };
    const mouse = (type, x, y, modifiers = 0) => debug.sendCommand('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, modifiers });
    const drag = async (from, to, modifiers = 0) => {
      await mouse('mouseMoved', from.x, from.y); await mouse('mousePressed', from.x, from.y, modifiers);
      for (let i = 1; i <= 8; i++) { await debug.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x + (to.x - from.x) * i / 8, y: from.y + (to.y - from.y) * i / 8, button: 'left', buttons: 1, modifiers }); await pause(16); }
      await mouse('mouseReleased', to.x, to.y, modifiers); await pause(120);
    };
    const tap = async point => { await mouse('mouseMoved', point.x, point.y); await mouse('mousePressed', point.x, point.y); await mouse('mouseReleased', point.x, point.y); await pause(120); };
    // Any Content-Security-Policy refusal on the page is a failure (the import map must run under the real policy).
    win.webContents.on('did-finish-load', () => { js("window.__csp = []; document.addEventListener('securitypolicyviolation', e => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI))").catch(() => {}); });
    const box = async selector => js(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, cx: r.x + r.width / 2, cy: r.y + r.height / 2 }; })()`);
    const saved = () => wait("document.querySelector('.studio-editor-top [role=status]').textContent==='Saved'");
    const playhead = async () => Number(await js("document.querySelector('.ste-playhead').getAttribute('aria-valuenow')"));
    const zoomNow = async () => js("(() => { const c = document.querySelector('.ste-clip'); return c.getBoundingClientRect().width + 1; })()");
    const tab = async name => { await js(`document.querySelector('.ste-tab[data-tab=${name}]').click()`); await pause(120); };
    const blur = () => js("document.activeElement?.blur(); document.body.focus()");
    const timeX = async t => { const content = await box('.ste-tl-content'), pps = await js("(() => { const c = document.querySelectorAll('.ste-clip')[1]; return parseFloat(c.style.left) / 2; })()"); return content.x + t * pps; };

    await win.loadURL(base + '/#/studio');
    // Studio 2.4: Create is the home, the videos are in the Library at their own address.
    await wait("!!document.querySelector('.stu-home-main .stu-idea')");
    assert.equal(await js("document.querySelector('.studio-page-host').textContent.includes('What will you make?')"), true, 'Create asks what to make');
    // The home is the prompt bar and its knobs, like Home (David 2026-12-15): no right panel, Kip and five bots floating above it.
    assert.equal(await js("!document.querySelector('.studio-page-host .stu-home .stu-side') && !document.querySelector('.studio-page-host .stu-home .stu-crumbs')"), true, 'No right panel on the home');
    // 2026-12-19: a mascot now draws several svg layers, so count the bots (each with its drawing), not every svg.
    assert.equal(await js("[...document.querySelectorAll('.stu-orbit .stu-orbit-bot')].filter(b => b.querySelector('svg')).length"), 5, 'Five bots float round Kip');
    assert.equal(await js("!!document.querySelector('.stu-orbit .stu-orbit-kip svg')"), true, 'Kip sits in the middle');
    // The orbit (approved 2026-12-15): the five bots circle Kip, behind his disc on the far half of a lap and in front on the
    // near half; the rings sway only a little (David 2026-12-16); Kip is live and his eyes follow the pointer.
    assert.deepEqual(await js("[...document.querySelectorAll('.stu-orbit-bot')].map(b => b.dataset.bot)"), ['lilac', 'gold', 'sage', 'ghost', 'rose']);
    const botsBefore = await js("[...document.querySelectorAll('.stu-orbit-bot')].map(b => b.style.left + b.style.top)");
    await pause(700);
    const botsAfter = await js("[...document.querySelectorAll('.stu-orbit-bot')].map(b => b.style.left + b.style.top)");
    assert.ok(botsAfter.every((place, i) => place !== botsBefore[i]), 'Every bot travels its orbit');
    assert.equal(await js("(() => { const k = +getComputedStyle(document.querySelector('.stu-orbit-kip')).zIndex; return [...document.querySelectorAll('.stu-orbit-bot')].every(b => (+getComputedStyle(b).zIndex < k) === b.classList.contains('stu-orbit-behind')); })()"), true, 'A bot behind Kip is under his disc, one in front over it');
    assert.equal(await js("[...document.querySelectorAll('.stu-orbit-bot')].every(b => { const s = +b.style.scale; return s >= .77 && s <= 1.11; })"), true, 'Bots shrink behind and grow in front');
    assert.equal(await js("(() => { const r = getComputedStyle(document.querySelector('.stu-orbit-ring')); return r.animationName + ':' + r.animationDirection; })()"), 'stu-orbit-sway:alternate', 'The rings sway, never turn');
    assert.equal(await js("document.querySelector('.stu-orbit-kip kairos-mascot').hasAttribute('follow-pointer') && document.querySelector('.stu-orbit-kip kairos-mascot').getAttribute('size')"), '88', 'Kip is 88 px and follows the pointer');
    // Reduced motion: everything stands still, the bots at their resting places.
    await devtools();
    try {
      await debug.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      await pause(200);
      assert.deepEqual(await js("[...document.querySelectorAll('.stu-orbit-bot')].map(b => b.style.left + ',' + b.style.top)"), ['14%,14%', '86%,22%', '4%,52%', '92%,62%', '22%,86%'], 'Resting places under reduced motion');
      assert.equal(await js("getComputedStyle(document.querySelector('.stu-orbit-ring')).animationName"), 'none', 'The rings stand still too');
    } finally {
      await debug.sendCommand('Emulation.setEmulatedMedia', { features: [] }); await pause(100);   // the next checks see the defaults
    }
    assert.equal(await js("(() => { const r = document.querySelector('.stu-orbit-rings svg').getBoundingClientRect(), t = document.querySelector('.stu-eyebrow').getBoundingClientRect(); return r.bottom <= t.top + 1; })()"), true, 'The rings end above the heading');
    assert.equal(await js("(() => { const o = document.querySelector('.stu-orbit').getBoundingClientRect(), c = document.querySelector('.stu-composer').getBoundingClientRect(); return o.bottom <= c.top && Math.abs((o.left + o.right) / 2 - (c.left + c.right) / 2) < 2; })()"), true, 'The art is centred above the bar');
    assert.equal(await js("location.pathname"), '/tab/studio', 'Create is the Studio home');
    await js("addEventListener('unhandledrejection', e => console.error('unhandled: ' + (e.reason?.stack || e.reason))); addEventListener('error', e => console.error('error: ' + e.message))");
    await js("document.getElementById('onboarding-overlay')?.classList.add('hidden')");
    await noOverflow(); await labels(); await capture('desktop-create');
    // Recent (approved 2026-12-15): the heading with All videos and Content on its line; a card is its picture (length, play
    // mark) and the title.
    assert.equal(await js("document.querySelector('.stu-home .stu-section-head h2').textContent"), 'Recent');
    assert.equal(await js("Math.round(document.querySelector('.stu-home .stu-section-head').getBoundingClientRect().width)"), 680, 'One 680 px column');
    assert.equal(await js("(() => { const probe = document.createElement('i'); probe.style.color = 'var(--accent)'; document.body.append(probe); const gold = getComputedStyle(probe).color; probe.remove(); return getComputedStyle(document.querySelector('.stu-title em')).color === gold; })()"), true, '"make?" is gold');
    assert.deepEqual(await js("[...document.querySelectorAll('.stu-section-links button')].map(b => b.textContent)"), ['All videos', 'Content']);
    assert.equal(await js("(() => { const h = document.querySelector('.stu-home .stu-section-head h2').getBoundingClientRect(), b = document.querySelector('.stu-open-content').getBoundingClientRect(); return Math.abs((h.top + h.bottom) / 2 - (b.top + b.bottom) / 2) < 6; })()"), true, 'The buttons stay on the heading line');
    assert.equal(await js("document.querySelectorAll('.stu-recent-card .stu-recent-play').length === document.querySelectorAll('.stu-recent-card').length && document.querySelectorAll('.stu-recent-card').length > 0"), true, 'Each recent film has a play mark');
    assert.equal(await js("!document.querySelector('.stu-recent-empty')"), true, 'No sentence under Recent');
    await js("document.querySelector('.stu-open-library').click()");
    await wait("!!document.querySelector('.studio-grid .studio-project') && !document.querySelector('.stu-library-head').hidden");
    assert.equal(await js("location.pathname"), '/tab/studio/library', 'The Library has its own address');
    // All videos (approved 2026-12-15): three quiet tabs replace the crumbs and the Videos / Content switch; Search, an
    // icon Sort and a gold New on the right; the filters with their counts beside the title; nothing chosen on opening.
    assert.deepEqual(await js("[...document.querySelectorAll('.stu-av-tabs .stu-av-tab')].map(b => b.textContent + ':' + b.getAttribute('aria-selected'))"),
      ['Create:false', 'All videos:true', 'Content:false'], 'Create, All videos and Content tabs');
    assert.equal(await js("document.querySelector('.stu-library-head h2').textContent"), 'All videos');
    assert.equal(await js("!document.querySelector('.stu-crumbs') && !document.querySelector('.stu-new') && document.querySelector('.stu-library-head .stu-meta').hidden"), true, 'No crumbs, new-video cards or count line');
    await wait("document.querySelector('.stu-av-filter[data-filter=all] .stu-av-count').textContent === String(document.querySelectorAll('.studio-grid .studio-project').length)");
    assert.deepEqual(await js("[...document.querySelectorAll('.stu-av-filter')].map(b => b.firstChild.textContent)"), ['All', 'Ready', 'Rendering', 'Drafts']);
    assert.equal(await js("document.querySelector('.stu-av-filter[data-filter=all]').getAttribute('aria-pressed')"), 'true');
    assert.equal(await js("document.querySelector('.stu-side').hidden && !document.querySelector('.studio-project[aria-current=true]')"), true, 'Nothing is chosen when the page opens');
    assert.equal(await js("(() => { const r = document.querySelector('.stu-av-new'), t = document.querySelector('.stu-av-tabs'); return getComputedStyle(r).backgroundColor !== 'rgba(0, 0, 0, 0)' && Math.abs(r.getBoundingClientRect().top - t.getBoundingClientRect().top) < 8; })()"), true, 'New sits on the tabs row');
    await js("document.querySelector('.stu-av-new').click()");
    assert.deepEqual(await js("[...document.querySelectorAll('.stu-menu .stu-menu-item')].map(b => b.textContent)"), ['From a brief', 'Blank', 'From a design'], 'New is a menu of the three ways in');
    assert.equal(await js("(() => { const m = document.querySelector('.stu-menu').getBoundingClientRect(), b = document.querySelector('.stu-av-new').getBoundingClientRect(); return Math.abs(m.right - b.right) < 2 && m.top >= b.bottom && m.right <= innerWidth; })()"), true, 'New opens right aligned under its button');
    await js("document.querySelector('.stu-menu').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    await js("document.querySelector('.stu-av-sort').click()");
    assert.deepEqual(await js("[...document.querySelectorAll('.stu-menu .stu-menu-item')].map(b => b.textContent + ':' + b.getAttribute('aria-checked'))"), ['Newest:true', 'Oldest:false'], 'Sort: Newest and Oldest');
    await js("document.querySelector('.stu-menu').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    assert.equal(await js("!document.querySelector('.stu-menu')"), true, 'Escape closes the menu');
    assert.ok(await js("document.querySelector('.studio-banner').textContent.includes('Kairos never installs')"));
    // The notice reads in order: its heading on one line above the sentence (it was squeezed into a column beside it).
    assert.equal(await js("(() => { const b = document.querySelector('.studio-banner'), h = b.querySelector('strong').getBoundingClientRect(), t = b.querySelector('p').getBoundingClientRect(); return h.height < 30 && h.bottom <= t.top + 1; })()"), true, 'The FFmpeg heading sits above its text');
    await wait("!!document.querySelector('.studio-thumbnail')?.width");
    await capture('desktop-projects'); await noOverflow(); await labels();
    win.setContentSize(390, 1000); await pause(350); await noOverflow(); await labels(); await capture('phone-projects');
    win.setContentSize(1440, 1000); await pause(350);
    // A card selects into the side panel; Open video opens it.
    await js("document.querySelector('.studio-project .stu-card-hit').click()");
    assert.equal(await js("document.querySelector('.studio-project').getAttribute('aria-current')"), 'true', 'The card is selected');
    assert.equal(await js("document.querySelector('.stu-side .stu-side-title').textContent"), await js("document.querySelector('.studio-project .stu-card-title').textContent"), 'The side panel shows the selected video');
    assert.deepEqual(await js("[...document.querySelectorAll('.stu-av-fact .stu-av-name')].map(n => n.textContent)"), ['Status', 'Cut', 'Format', 'Style', 'Delivery'], 'Five rows');
    assert.deepEqual(await js("[...document.querySelectorAll('.stu-av-foot button')].map(b => b.textContent)"), ['Content', 'Open'], 'Content and a gold Open');
    assert.equal(await js("Math.round(document.querySelector('.stu-side').getBoundingClientRect().width)"), 296, 'The panel is 296 px');
    await capture('desktop-all-videos-chosen');
    const side = await js("(() => { const a = getComputedStyle(document.querySelector('.stu-side')), b = getComputedStyle(document.getElementById('sidebar')); return [a.backgroundColor, b.backgroundColor, a.borderTopLeftRadius]; })()");
    assert.deepEqual([side[0], side[2]], [side[1], '12px'], 'The video panel is a side card in the sidebar fill (row 56)');
    // A second click lets go; the panel's close too.
    await js("document.querySelector('.studio-project .stu-card-hit').click()");
    assert.equal(await js("document.querySelector('.stu-side').hidden && document.querySelector('.studio-project').getAttribute('aria-current')"), 'false', 'A second click lets go');
    await js("document.querySelector('.studio-project .stu-card-hit').click()");
    await js("document.querySelector('.stu-av-close').click()");
    assert.equal(await js("document.querySelector('.stu-side').hidden"), true, 'Close lets go');
    // A narrow page area: the panel moves above the grid, nothing overlaps, nothing scrolls sideways.
    await js("document.querySelector('.studio-project .stu-card-hit').click()");
    for (const width of [900, 640, 420]) {
      win.setContentSize(width, 1000); await pause(350); await noOverflow();
      const order = await js("(() => { const s = document.querySelector('.stu-side').getBoundingClientRect(), g = document.querySelector('.studio-grid').getBoundingClientRect(); return { above: s.bottom <= g.top + 1, beside: s.left >= g.right - 1 }; })()");
      const pageArea = await js("document.querySelector('.studio-view').getBoundingClientRect().width");
      assert.ok(pageArea <= 720 ? order.above : order.beside, `At ${width} px (page area ${Math.round(pageArea)}) the panel is ${pageArea <= 720 ? 'above' : 'beside'} the grid`);
      assert.equal(await js("(() => { const t = document.querySelector('.stu-av-tabs').getBoundingClientRect(), n = document.querySelector('.stu-av-new').getBoundingClientRect(); return n.top >= t.bottom - 1 || n.left >= t.right - 1; })()"), true, `At ${width} px New never overlaps the tabs`);
      // The chosen video's rows and buttons use the card's whole width, and no button breaks its word.
      const card = await js("(() => { const s = document.querySelector('.stu-side'), pad = parseFloat(getComputedStyle(s).paddingRight), f = document.querySelector('.stu-av-foot'); return { gap: Math.round(s.getBoundingClientRect().right - pad - f.getBoundingClientRect().right), tall: [...f.querySelectorAll('button')].map(b => { const r = document.createRange(); r.selectNodeContents(b); return Math.round(r.getBoundingClientRect().height); }) }; })()");
      assert.ok(card.gap <= 2 && card.tall.every(h => h <= 28), `At ${width} px the card is filled and its buttons stay on one line (${JSON.stringify(card)})`);
      const field = await js("(() => { const s = getComputedStyle(document.querySelector('.stu-av-tools .stu-search input')); return [s.backgroundColor, s.borderTopWidth, s.boxShadow]; })()");
      assert.deepEqual(field, ['rgba(0, 0, 0, 0)', '0px', 'none'], `At ${width} px Search is one field in one box`);
      await capture(`all-videos-${width}`);
    }
    win.setContentSize(1440, 1000); await pause(350);
    await js("document.querySelector('.stu-side [data-open-video]').click()");
    await wait("!!document.querySelector('.studio-stage canvas') && document.querySelectorAll('.ste-clip').length===3");
    await devtools();
    assert.equal(await js('location.pathname + location.hash'), '/tab/studio/' + id, 'the open video has its own address');
    assert.equal(await js(`(() => { const c=document.querySelector('.studio-stage canvas'), pixels=c.getContext('2d').getImageData(0,0,c.width,c.height).data; return pixels.some((v,i)=>i%4===3 && v>0) && new Set(pixels).size>8; })()`), true, 'Preview draws real content');
    // The docked layout: beats and assets, the preview, the inspector, the timeline under them.
    assert.deepEqual(await js("['.ste-left','.ste-centre','.ste-right','.ste-timeline'].map(s => { const r = document.querySelector(s).getBoundingClientRect(); return r.width > 150 && r.height > 120; })"), [true, true, true, true], 'Four docked panes');
    assert.ok(await js("document.querySelector('.ste-left').getBoundingClientRect().right <= document.querySelector('.ste-centre').getBoundingClientRect().left && document.querySelector('.ste-centre').getBoundingClientRect().bottom <= document.querySelector('.ste-timeline').getBoundingClientRect().top"), 'Beats left of the preview, timeline below');
    assert.equal(await js("document.querySelectorAll('.ste-guide[data-guide=copy]').length"), 1, 'Copy safe area guide over the preview');
    assert.equal(await js("!!document.querySelector('[aria-label=\"Scene as JSON\"]')"), false, 'No raw JSON editing');
    // A title beat shows only the fields it draws (click-through 2026-11-05: every field showed on every beat).
    const shown = label => js(`!document.querySelector('[aria-label=${JSON.stringify(label)}]').closest('[hidden]')`);
    assert.deepEqual([await shown('Text'), await shown('Supporting text'), await shown('Number'), await shown('List items, one per line'), await shown('Video image'), await shown('Upload an image')],
      [true, true, false, false, false, false], 'Title beat fields');
    await js("document.querySelector('[aria-label=\"Beat kind\"]').value='list'; document.querySelector('[aria-label=\"Beat kind\"]').dispatchEvent(new Event('change',{bubbles:true}))");
    await wait("!document.querySelector('[aria-label=\"List items, one per line\"]').closest('[hidden]')");
    assert.equal(await shown('Supporting text'), false, 'A list has no supporting text');
    await js("document.querySelector('[aria-label=\"Beat kind\"]').value='title'; document.querySelector('[aria-label=\"Beat kind\"]').dispatchEvent(new Event('change',{bubbles:true}))");
    await wait("!!document.querySelector('[aria-label=\"List items, one per line\"]').closest('[hidden]')");
    await edit('Text', 'Changed opening');
    await saved();
    assert.ok(writes.some(w => w.method === 'PUT' && w.body.beats[0].text === 'Changed opening'));
    assert.ok(await js("document.querySelector('.ste-clip').textContent.includes('Changed opening')"), 'The clip shows the edit');
    await edit('Text', 'invalid fixture');
    await wait("document.querySelector('[data-error-path=\"beats[0].text\"]').textContent.includes('shorten')");
    await edit('Text', 'Valid opening');
    await saved();
    await edit('Video title', '');
    await wait("document.querySelector('[data-error-path=title]').textContent.includes('must not be empty')");
    await edit('Video title', 'Spring season');
    await saved();
    await js("document.querySelector('[aria-label=\"Move beat 1 down\"]').click()");
    await wait("document.querySelector('.studio-beat button').textContent.includes('Every kid plays')");
    await saved();
    assert.equal(project.beats[1].text, 'Valid opening');
    await click('Undo');
    await wait("document.querySelector('.studio-beat button').textContent.includes('Valid opening')");
    await saved();
    // The undo steps outlive a closed editor, but never another device's change: with nothing changed Undo still works on
    // opening again; after a change made elsewhere it is off, and that change stays.
    const undoOff = () => js("[...document.querySelectorAll('.studio-view button')].find(b => b.textContent === 'Undo').disabled");
    const leaveEditor = async () => { await click('Projects'); await wait("!document.querySelector('.studio-stage') && !!document.querySelector('.studio-project .stu-card-hit')"); };
    const openEditor = async () => {
      await js("import('/static/js/api.js').then(m => { m.clearSharedReads(); return true; })");
      await js("document.querySelector('.studio-project').getAttribute('aria-current') === 'true' || document.querySelector('.studio-project .stu-card-hit').click()");
      await wait("!!document.querySelector('.stu-side [data-open-video]')");
      await js("document.querySelector('.stu-side [data-open-video]').click()");
      await wait("!!document.querySelector('.studio-stage canvas') && document.querySelectorAll('.ste-clip').length===3");
    };
    await leaveEditor(); await openEditor();
    assert.equal(await undoOff(), false, 'Opened again with nothing changed: Undo still works');
    await leaveEditor();
    Object.assign(project, { title: 'Changed elsewhere', version: project.version + 1 });
    await openEditor();
    assert.equal(await js("document.querySelector('[aria-label=\"Video title\"]').value"), 'Changed elsewhere');
    assert.equal(await undoOff(), true, 'Undo cannot replace a change made while the editor was closed');
    await edit('Video title', 'Spring season'); await saved();

    // Timeline: clips sized by length, zoom by button and key, fit.
    const sizes = await js("[...document.querySelectorAll('.ste-clip')].map(c => Math.round(c.getBoundingClientRect().width))");
    assert.ok(Math.max(...sizes) - Math.min(...sizes) <= 1, 'Three one-bar beats are the same length: ' + sizes);
    const fitWidth = await zoomNow();
    await click('+'); assert.ok(Math.abs(await zoomNow() / fitWidth - 1.5) < .02, 'Zoom in button');
    await blur(); await press('='); assert.ok(Math.abs(await zoomNow() / fitWidth - 2.25) < .03, 'Zoom in key');
    await press('-'); await press('\\');
    assert.ok(Math.abs(await zoomNow() - fitWidth) < 2, 'Fit returns to the whole video');
    assert.ok(await js("document.querySelector('.ste-tl-content').getBoundingClientRect().width - 120 <= document.querySelector('.ste-tl-scroll').clientWidth"), 'Fit shows it all');
    // Playhead drag on the ruler, with snapping to a beat edge; Shift turns snapping off.
    const ruler = await box('.ste-lane.ste-ruler');
    await drag({ x: await timeX(0), y: ruler.cy }, { x: await timeX(3), y: ruler.cy });
    assert.ok(Math.abs(await playhead() - 3) < .05, 'Playhead dragged to 3 s: ' + await playhead());
    assert.ok((await js("document.querySelector('.ste-clock').textContent")).startsWith('00:03'), 'Timecode follows the playhead');
    const pps = (await timeX(1)) - (await timeX(0));
    await drag({ x: await timeX(3), y: ruler.cy }, { x: (await timeX(2)) + 5, y: ruler.cy });
    assert.equal(await playhead(), 2, 'Snapped to the beat edge');
    await drag({ x: await timeX(2), y: ruler.cy }, { x: (await timeX(2)) + 5, y: ruler.cy }, MODS.shift);
    assert.ok(Math.abs(await playhead() - (2 + 5 / pps)) < .02, 'Shift drags without snapping');
    // Selection: a click selects the clip and opens it in the inspector.
    await tap({ x: (await box('.ste-clip[data-index="1"]')).cx, y: (await box('.ste-clip[data-index="1"]')).cy });
    assert.equal(await js("document.querySelector('.ste-clip.selected').dataset.index"), '1');
    assert.equal(await js("document.querySelector('.ste-inspector-head h3').textContent"), 'Beat 2 of 3');
    assert.equal(await js("document.querySelector('[aria-label=\"Text\"]').value"), 'Every kid plays');
    assert.ok(await js("document.querySelector('.studio-beat[data-index=\"1\"]').classList.contains('selected')"), 'The beat list follows');
    // Drag a clip to reorder: the first beat to the end.
    const first = await box('.ste-clip[data-index="0"]'), last = await box('.ste-clip[data-index="2"]');
    await drag({ x: first.cx, y: first.cy }, { x: last.x + last.w * .8, y: last.cy });
    await saved();
    assert.deepEqual(project.beats.map(b => b.id), ['message', 'end', 'title'], 'Dragged to the end');
    assert.equal(await js("document.querySelector('.ste-clip.selected').dataset.index"), '2', 'The moved beat stays selected');
    // Drag a clip's right edge: bars in half steps, with the length shown while dragging.
    const second = await box('.ste-clip[data-index="1"]');
    await mouse('mouseMoved', second.x + second.w - 2, second.cy); await mouse('mousePressed', second.x + second.w - 2, second.cy);
    for (let i = 1; i <= 6; i++) { await debug.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: second.x + second.w - 2 + pps * i / 6, y: second.cy, button: 'left', buttons: 1 }); await pause(16); }
    assert.ok((await js("document.querySelector('.ste-tip').textContent")).includes('1.5 bars'), 'Trim shows its length');
    await mouse('mouseReleased', second.x + second.w - 2 + pps, second.cy); await pause(120);
    await saved();
    assert.equal(project.beats[1].bars, 1.5, 'Trimmed to 1.5 bars');
    assert.ok(Math.abs(((await box('.ste-clip[data-index="1"]')).w + 1) / ((await box('.ste-clip[data-index="0"]')).w + 1) - 1.5) < .03, 'The clip is 1.5 times its one-bar neighbour');
    await capture('desktop-editor'); await noOverflow(); await labels();

    // Keyboard: play and pause, J/K/L, frame steps, beat edges, work area, delete, duplicate, undo and redo.
    await blur(); await tap({ x: (await box('.ste-clip[data-index="0"]')).cx, y: (await box('.ste-clip[data-index="0"]')).cy });
    await press('Home'); assert.equal(await playhead(), 0);
    await press(' '); await pause(300);
    assert.equal(await js("document.querySelector('.ste-play').textContent"), 'Pause', 'Space plays');
    await press(' '); assert.equal(await js("document.querySelector('.ste-play').textContent"), 'Play', 'Space pauses');
    assert.ok(await playhead() > 0, 'It played');
    await press('l'); await press('l'); assert.equal(await js("document.querySelector('.ste-rate').textContent"), '2x', 'L twice is double speed');
    await press('k'); assert.equal(await js("document.querySelector('.ste-play').textContent"), 'Play', 'K stops');
    await press('j'); assert.equal(await js("document.querySelector('.ste-rate').textContent"), '-1x', 'J plays backwards'); await press('k');
    await press('Home'); await press('ArrowRight'); assert.equal(await playhead(), +(1 / 30).toFixed(2));
    await press('ArrowRight', 'shift'); assert.equal(await playhead(), +(11 / 30).toFixed(2), 'Shift steps ten frames');
    await press('ArrowLeft'); assert.equal(await playhead(), +(10 / 30).toFixed(2));
    await press('ArrowDown'); assert.equal(await playhead(), 2, 'Next beat edge');
    // Failed once and never said how: each key's arrival, where it landed and what stood after it are in the message now.
    await js(`(() => { window.__ioKeys = []; window.__ioHear = e => { const t = e.target, dialog = document.querySelector('.confirm-panel, dialog[open]'); const was = { key: e.key, on: (t.tagName || '') + '.' + (t.className || ''), dialog: dialog?.className || '', editor: document.querySelector('.ste-shell') === window.__ioShell };
      window.__ioKeys.push(was); setTimeout(() => { was.taken = e.defaultPrevented; was.at = document.querySelector('.ste-playhead')?.getAttribute('aria-valuenow'); was.text = document.querySelector('.ste-work-text')?.textContent; }, 0); };
      window.__ioShell = document.querySelector('.ste-shell'); addEventListener('keydown', window.__ioHear, true); return true; })()`);
    await press('i'); await press('ArrowDown'); await press('o');
    const work = await js(`(() => { removeEventListener('keydown', window.__ioHear, true); return { shown: !document.querySelector('.ste-workarea').hidden, text: document.querySelector('.ste-work-text').textContent, focused: document.hasFocus(), keys: window.__ioKeys }; })()`);
    assert.ok(work.shown && work.text === 'Work area 00:02.00 to 00:05.00', 'I and O set the work area: ' + JSON.stringify(work));
    await press('ArrowUp'); await press('ArrowUp'); await press(' '); await pause(250); await press(' ');
    assert.ok(await playhead() >= 2, 'Playback starts at the work area');
    await press('x', 'alt'); assert.equal(await js("document.querySelector('.ste-workarea').hidden"), true, 'Alt + X clears it');
    await press('Delete'); await saved();
    assert.equal(project.beats.length, 2, 'Delete removes the selected beat');
    await press('z', 'ctrl'); await saved(); assert.equal(project.beats.length, 3, 'Ctrl + Z undoes');
    await press('z', 'ctrl', 'shift'); await saved(); assert.equal(project.beats.length, 2, 'Ctrl + Shift + Z redoes');
    await press('y', 'ctrl'); await press('z', 'ctrl'); await saved(); assert.equal(project.beats.length, 3);
    await press('d', 'ctrl'); await saved(); assert.equal(project.beats.length, 4, 'Ctrl + D duplicates');
    assert.equal(project.beats[1].text, project.beats[0].text);
    await press('z', 'ctrl'); await saved(); assert.equal(project.beats.length, 3);
    await press('ArrowRight', 'alt'); await saved(); assert.deepEqual(project.beats.map(b => b.id), ['message', 'title', 'end'], 'Alt + Right moves the beat later');
    await press('ArrowLeft', 'alt'); await saved();
    await press('n'); assert.equal(await js("document.querySelector('[aria-label=\"Snapping (N)\"]').getAttribute('aria-pressed')"), 'false', 'N turns snapping off');
    await press('n');
    await press('g'); assert.equal(await js("document.querySelector('.ste-guides').hidden"), true, 'G hides the guides'); await press('g');
    await press('?', 'shift'); assert.equal(await js("document.querySelector('.ste-sheet').open"), true, '? opens the shortcuts');
    assert.ok(await js("document.querySelector('.ste-sheet').textContent.includes('Set the start or end of the work area')"));
    await capture('desktop-shortcuts');
    await press('Escape'); assert.equal(await js("document.querySelector('.ste-sheet').open"), false);
    // Keys typed into a field stay in the field.
    const before = await playhead();
    await js("document.querySelector('[aria-label=\"Text\"]').focus()");
    await press('Home'); await press('ArrowRight'); await press('End'); await pause(100);
    assert.equal(await playhead(), before, 'Keys typed in a field are not shortcuts');
    assert.equal(project.beats.length, 3);
    await blur();

    // Aspect, playback button, render queue and downloads (Render tab), history (History tab).
    await js("document.querySelector('[aria-label=\"Preview aspect\"]').value='9:16'; document.querySelector('[aria-label=\"Preview aspect\"]').dispatchEvent(new Event('change'))");
    await wait("document.querySelector('.studio-stage canvas')?.height===1920");
    assert.ok(await js("(() => { const f = document.querySelector('.ste-frame').getBoundingClientRect(); return Math.abs(f.width / f.height - 9 / 16) < .02; })()"), 'The preview keeps its aspect');
    await tab('render');
    // S7: one switch, workprint or master, says the route on this computer; the one button makes the chosen one.
    await wait("document.querySelector('.ste-route')?.textContent.startsWith('Workprint: 960 x 540 at 30 frames a second')");
    assert.equal(await js("document.querySelector('.ste-mode input:checked').value"), 'workprint', 'Workprint is the default');
    assert.ok(await js("document.querySelector('.ste-route').textContent.includes(\"drawn by Kairos's 2D engine; encoded on this computer's processor (libx264)\")"));
    await js("document.querySelector('.ste-mode input[value=master]').click()"); await pause(150);
    await wait("document.querySelector('.ste-route')?.textContent.startsWith('Master: 1920 x 1080')");
    assert.equal(await js("document.querySelector('[data-make]').dataset.make"), 'master');
    await capture('desktop-render-switch');
    await click('Make master');
    await wait("document.querySelector('.studio-job')?.textContent.includes('rendering')");
    await wait("document.querySelector('.studio-job')?.textContent.includes('encoding')");
    await wait("!!document.querySelector('.studio-download video')");
    assert.equal(writes.filter(w => w.path === `/api/videos/${id}/render`).at(-1).body.mode, 'master', 'Make master asks for the master');
    assert.equal(await js("document.querySelectorAll('.studio-download a[download]').length"), 3);
    assert.ok(await js("document.querySelector('.studio-job').textContent.includes('end card stays still')"));
    // The delivery panel on the file card: the master's checks passed (the card lists only problems and notes), with the
    // line that the audio was not listened to; the whole report is in the Delivery tab.
    assert.equal(await js("document.querySelector('.studio-download[data-render-mode=master] .studio-delivery').dataset.delivery"), 'ok');
    assert.equal(await js("document.querySelectorAll('.studio-download[data-render-mode=master] .studio-delivery-rows li').length"), 0);
    assert.equal(await js("document.querySelector('.studio-download[data-render-mode=master] .studio-publish').dataset.publish"), 'ok');
    assert.ok(await js("document.querySelector('.studio-delivery').textContent.includes('The audio was measured, not listened to.')"));
    assert.ok(await js("document.querySelector('.studio-delivery').textContent.includes(\"encoded on this computer's processor (libx264)\")"), 'The panel says which route made the file');
    // Workprint then master: a workprint is listed beside the master, its failed check is an error, not a note.
    await js("document.querySelector('.ste-mode input[value=workprint]').click()"); await pause(150);
    await click('Make workprint');
    await wait("!!document.querySelector('.studio-workprint video')");
    assert.equal(writes.filter(w => w.path === `/api/videos/${id}/render`).at(-1).body.mode, 'workprint', 'Make workprint asks for a workprint');
    assert.equal(await js("document.querySelector('.studio-workprint .studio-delivery').dataset.delivery"), 'problems');
    assert.ok(await js("document.querySelector('.studio-workprint .studio-delivery h5').textContent.startsWith('Delivered with problems')"));
    assert.ok(await js("document.querySelector('.studio-workprint li[data-ok=false]').textContent.includes('0.80 s apart')"));
    assert.ok(await js("[...document.querySelectorAll('.studio-job strong')].some(n => /Workprint MP4.*delivered with problems/.test(n.textContent))"), 'The job is marked delivered with problems');
    assert.equal(await js("document.querySelector('.studio-workprint .studio-publish').dataset.publish"), 'draft', 'A workprint is a draft, never posted');
    await js("document.querySelector('.studio-download[data-render-mode=master] .studio-delivery').scrollIntoView()");
    await capture('desktop-delivery-panel');
    // The Delivery tab (S7): the whole report of the file the card opened, in problems, notes and passes, its contact
    // sheet, the joins sheet with both sides of each join, the first frame, and whether Content may post the file.
    await js("[...document.querySelectorAll('.studio-workprint button')].find(b => b.textContent === 'Open the delivery report').click()");
    await wait("document.querySelector('.ste-tab[data-tab=delivery]').getAttribute('aria-selected')==='true' && !!document.querySelector('.ste-delivery .studio-delivery-full')");
    assert.equal(await js("document.querySelector('.ste-delivery [aria-label=\"File to report on\"]').value"), '16-9-w1.mp4');
    assert.equal(await js("document.querySelector('.ste-delivery .studio-publish').dataset.publish"), 'draft');
    assert.deepEqual(await js("[...document.querySelectorAll('.ste-delivery [data-check-group]')].map(g => [g.dataset.checkGroup, g.querySelectorAll('li').length])"),
      [['problems', 1], ['notes', 0], ['passes', 1]]);
    assert.ok(await js("document.querySelector('.ste-delivery [data-check-group=problems] li[data-ok=false]').textContent.includes('0.80 s apart')"));
    assert.equal(await js("document.querySelectorAll('.ste-delivery .studio-join[data-join=\"1\"] img').length"), 2, 'Both sides of the join');
    assert.ok(await js("/^Join 1, shot [1-3] into shot [1-3] at 0:02\.0$/.test(document.querySelector('.ste-delivery .studio-join figcaption').textContent)"));
    await wait("[...document.querySelectorAll('.ste-delivery img')].every(i => i.complete && i.naturalWidth > 0)");
    await capture('desktop-delivery-tab'); await noOverflow(); await labels();
    // The master: every check passed, Content can post it.
    await js("(() => { const s = document.querySelector('.ste-delivery [aria-label=\"File to report on\"]'); s.value = '16-9-v1.mp4'; s.dispatchEvent(new Event('change')); })()"); await pause(150);
    assert.equal(await js("document.querySelector('.ste-delivery .studio-publish').dataset.publish"), 'ok');
    assert.equal(await js("document.querySelectorAll('.ste-delivery [data-check-group=passes] li[data-ok=true]').length"), 2);
    // Studio 2.4: the Delivery check page, the same report as a full page, opened from the tab.
    await click('Open the delivery check');
    await wait("!!document.querySelector('.stu-checks li') && location.pathname === '/tab/studio/delivery-' + " + JSON.stringify(id));
    assert.deepEqual(await js("[...document.querySelectorAll('.stu-checks li')].map(li => [li.dataset.ok, li.querySelector('b').textContent])"), [['true', 'Passed'], ['true', 'Passed']], 'Every check with its word');
    assert.ok(await js("document.querySelector('.studio-page-host .stu-meta').textContent.startsWith('2 passed · 0 problems')"), 'The page says what passed');
    assert.equal(await js("document.querySelector('.studio-page-host .stu-side-foot a[download]').getAttribute('href')"), `/api/videos/${id}/renders/16-9-v1.mp4`, 'Save a copy downloads the master');
    assert.equal(await js("document.querySelectorAll('.stu-stills button').length"), 3, 'Each still opens full size');
    assert.ok(await js("[...document.querySelectorAll('.stu-before-after img')].map(i => i.src).join() .includes('16-9-w1.mp4/frame')"), 'The workprint beside the master');
    await wait("[...document.querySelectorAll('.studio-page-host img')].every(i => i.complete && i.naturalWidth > 0)");
    await capture('desktop-delivery-check'); await noOverflow(); await labels();
    win.setContentSize(390, 1000); await pause(400); await noOverflow(); await labels(); await capture('phone-delivery-check');
    assert.deepEqual(await js("[...document.querySelectorAll('.stu-checks li')].map(li => { const [m, n, t, w] = ['.stu-check-mark', 'strong', ':scope > span:not(.stu-check-mark)', 'b'].map(q => li.querySelector(q).getBoundingClientRect()); return [m.right <= n.left && w.left >= n.right - 1, m.top < t.top && w.top < t.top, t.top >= n.bottom - 1]; })"), [[true, true, true], [true, true, true]], 'On a phone a check reads mark, name and word, with what it found under them');
    win.setContentSize(1440, 1000); await pause(300);
    await js("[...document.querySelectorAll('.stu-top-actions button')].find(b => b.textContent.trim() === 'Timeline').click()");
    await wait("!!document.querySelector('.studio-stage canvas') && !!document.querySelector('.ste-clip')");
    await tab('delivery');
    await js("(() => { const s = document.querySelector('.ste-delivery [aria-label=\"File to report on\"]'); s.value = '16-9-v1.mp4'; s.dispatchEvent(new Event('change')); })()"); await pause(150);
    // Sheets and stills open full size.
    await js("document.querySelector('.ste-delivery .studio-delivery-picture').click()");
    await wait("!!document.querySelector('dialog.studio-lightbox[open] img')");
    await capture('desktop-delivery-lightbox');
    await js("document.querySelector('dialog.studio-lightbox button').click()");
    await wait("!document.querySelector('dialog.studio-lightbox')");
    win.setContentSize(390, 1000); await pause(400); await noOverflow(); await labels();
    await js("document.querySelector('.ste-delivery').scrollIntoView()"); await capture('phone-delivery-tab');
    win.setContentSize(1440, 1000); await pause(300);
    await tab('render');
    // The two-up compare: the same time from the workprint and the master.
    assert.ok(await js("(() => { const a = document.querySelector('.studio-compare img[data-compare=workprint]'), b = document.querySelector('.studio-compare img[data-compare=master]'); return a.src.includes('16-9-w1.mp4/frame?t=') && b.src.includes('16-9-v1.mp4/frame?t=') && a.src.split('?')[1] === b.src.split('?')[1]; })()"), 'Workprint and master frames at the same time');
    await js("document.querySelector('.studio-compare').scrollIntoView()");
    await capture('desktop-delivery');
    assert.equal(await js("document.querySelectorAll('.studio-download[data-render-mode=master] a[download]').length"), 3);
    // The preview's own pixels beside the window capture: after a phone-width resize the offscreen window capture can show
    // the frame empty (the same happens to desktop-ready on the base commit), while the canvas holds the picture.
    fs.writeFileSync(path.join(output, 'desktop-render-canvas.png'), Buffer.from((await js("document.querySelector('.studio-stage canvas').toDataURL('image/png')")).split(',')[1], 'base64'));
    // Look and fix: the estimate in a confirm dialog first (Cancel starts nothing), then Start queues a job with its own
    // label, its summary when ready, and a link to the run's findings page.
    await click('Look and fix');
    await wait("!!document.querySelector('.confirm-panel')");
    assert.ok(await js("document.querySelector('.confirm-panel').textContent.includes('Look and fix?')"), 'The dialog names the loop');
    assert.ok(await js("document.querySelector('.confirm-panel').textContent.includes('at most 4 looks by Claude Code')"), 'The dialog shows the estimate');
    assert.ok(await js("document.querySelector('.confirm-panel').textContent.includes('Nothing is published and no master is made.')"));
    await js("[...document.querySelectorAll('.confirm-panel button')].find(n=>n.textContent==='Cancel').click()");
    await wait("!document.querySelector('.confirm-panel')");
    assert.equal(writes.filter(w => w.path === `/api/videos/${id}/lookfix`).length, 0, 'Cancel starts no run');
    await click('Look and fix');
    await wait("!!document.querySelector('.confirm-panel')");
    await capture('desktop-lookfix-estimate');
    await js("[...document.querySelectorAll('.confirm-panel button')].find(n=>n.textContent==='Start').click()");
    await wait("!!document.querySelector('.studio-job[data-job-kind=lookfix]')");
    const lookWrites = writes.filter(w => w.path === `/api/videos/${id}/lookfix`);
    assert.equal(lookWrites.length, 1, 'Start asks for one run');
    assert.ok(project.aspects.includes(lookWrites[0].body.aspect) && Object.keys(lookWrites[0].body).join() === 'aspect', 'The run is for one chosen aspect, and the body is only that');
    assert.ok(await js("document.querySelector('.studio-job[data-job-kind=lookfix] strong').textContent.includes('Look and fix')"), 'The job card says Look and fix');
    await wait("document.querySelector('.studio-job[data-job-kind=lookfix] strong')?.textContent.includes('ready')", 600);
    assert.ok(await js("document.querySelector('.studio-job[data-job-kind=lookfix]').textContent.includes('nothing open matters')"), 'The summary shows on the job');
    const runLink = await js("document.querySelector('.studio-job[data-job-kind=lookfix] a[data-lookfix-run]')?.getAttribute('href')");
    assert.equal(runLink, `/api/videos/${id}/lookfix/lrun1.md`, 'The link opens the run page');
    assert.equal(await js("document.querySelector('.studio-job[data-job-kind=lookfix] a[data-lookfix-run]').textContent"), 'Findings, pass by pass');
    assert.ok((await js(`fetch(${JSON.stringify(`/api/videos/${id}/lookfix/lrun1.md`)}).then(r => r.text())`)).startsWith('# Look and fix: Spring season'), 'The run page is served');
    await js("document.querySelector('.studio-job[data-job-kind=lookfix]').scrollIntoView()");
    await capture('desktop-lookfix-job');
    await capture('desktop-render');
    await tab('history');
    await wait("[...document.querySelectorAll('.studio-view button')].some(n=>n.textContent.startsWith('Restore version'))");
    await js("[...document.querySelectorAll('.studio-view button')].find(n=>n.textContent.startsWith('Restore version')).click()");
    await wait("!!document.querySelector('.confirm-panel')");
    await js("[...document.querySelectorAll('.confirm-panel button')].find(n=>n.textContent==='Cancel').click()");
    assert.equal(writes.filter(w => w.path.includes('/restore/')).length, 0, 'Restore requires confirmation');
    await tab('project');

    // Pane sizes are remembered per person: drag the beats pane wider, reload, it stays.
    const split = await box('.ste-split-left'), leftBefore = (await box('.ste-left')).w;
    await drag({ x: split.cx, y: split.cy }, { x: split.cx + 60, y: split.cy });
    assert.ok(Math.abs((await box('.ste-left')).w - leftBefore - 60) < 3, 'The beats pane widened');
    const stored = JSON.parse(await js("localStorage.getItem('kairos:studio-editor:v1:Alex')"));
    assert.equal(stored.left, Math.round(leftBefore + 60)); assert.equal(stored.rightTab, 'project');
    await js(`(async()=>{ const m=await import('/static/js/chatContent.js'); const body=document.createElement('div'); body.id='studio-chat-test'; document.querySelector('.studio-view').prepend(body); m.renderMessageBody(body,'[Video: Spring season](/videos/${id})','s1'); })()`);
    // The one card for each thing Kairos makes (chat_deliverable_cards, on) takes the plain card's place once the server has answered.
    const inStudio = `[...document.querySelectorAll('#studio-chat-test [data-video="${id}"] button')].find(b=>b.textContent==='Studio')`;
    await wait(`!!${inStudio}`); assert.equal(await js("document.querySelectorAll('#studio-chat-test .video-card-link').length"), 0, 'The plain card is gone');
    await js(`${inStudio}.click()`);
    await wait("!!document.querySelector('.studio-stage canvas')");
    // Jobs and downloads recover after the view has been torn down and mounted again.
    await wait("!!document.querySelector('.studio-download video')");
    await win.loadURL(base + '/?reload=1#/studio/' + id); await wait("!!document.querySelector('.studio-stage canvas') && !!document.querySelector('.ste-left')");
    assert.ok(Math.abs((await box('.ste-left')).w - (leftBefore + 60)) < 3, 'Width remembered after a reload');
    assert.equal(await js("document.querySelector('.ste-tab[data-tab=project]').getAttribute('aria-selected')"), 'true', 'Inspector tab remembered');
    await js("localStorage.removeItem('kairos:studio-editor:v1:Alex')");
    await tab('beat');

    // Both themes: the editor uses only working tokens, so a dark base re-derives it.
    await capture('desktop-light');
    await js("import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: 'color', color: '#1f1b18' }))"); await pause(400);
    assert.notEqual(await js("getComputedStyle(document.querySelector('.ste-pane')).backgroundColor"), 'rgb(251, 246, 238)', 'Dark base reaches the panes');
    await capture('desktop-dark'); await labels();
    await js("import('/static/js/appearance.js').then(m => m.updateAppearance({ mode: 'default' }))"); await pause(300);
    // 2026-11-10: the colour base round trip leaves an animated background effect saved in Appearance, and with it
    // running this offscreen window's captures show every 2D canvas blank, though the pixels are right (checked) and
    // no context is lost. Clear the test profile's appearance and reload so the captures below show what a person sees.
    await js("localStorage.removeItem('jarvis:appearance:v1:Alex')");
    await win.loadURL(base + '/?theme=1#/studio/' + id); await wait("!!document.querySelector('.studio-stage canvas') && !!document.querySelector('.ste-clip')"); await devtools();

    // Phone: the same parts stacked, no splitters, 44px targets, nothing sideways.
    for (const width of [390, 1440]) {
      win.setContentSize(width, 1000); await pause(400); await noOverflow(); await labels();
      await capture(width === 390 ? 'phone-editor' : 'desktop-ready');
      // The preview's own pixels beside the window capture (offscreen captures have shown it blank late in a run).
      fs.writeFileSync(path.join(output, (width === 390 ? 'phone-editor' : 'desktop-ready') + '-canvas.png'),
        Buffer.from((await js("document.querySelector('.studio-stage canvas').toDataURL('image/png')")).split(',')[1], 'base64'));
      if (width === 390) {
        assert.deepEqual(await js("[...document.querySelectorAll('.studio-view button,.studio-view select,.studio-view input:not([type=checkbox]),.studio-view summary')].filter(n=>n.getBoundingClientRect().height>0 && n.getBoundingClientRect().height<43).map(n=>n.outerHTML.slice(0, 120))"), [], 'Phone targets are at least 44px');
        assert.equal(await js("[...document.querySelectorAll('.ste-split')].every(n => getComputedStyle(n).display === 'none')"), true, 'No splitters on a phone');
        assert.ok(await js("(() => { const c = document.querySelector('.ste-centre').getBoundingClientRect(), t = document.querySelector('.ste-timeline').getBoundingClientRect(), r = document.querySelector('.ste-right').getBoundingClientRect(); return c.bottom <= t.top && t.bottom <= r.top && Math.abs(c.width - t.width) < 2; })()"), 'Preview, timeline and inspector stacked');
        assert.equal(await js("getComputedStyle(document.querySelector('.studio-view > .view-header')).display"), 'none', 'The page header stays hidden while editing');
        assert.equal(await js(`(() => { const c=document.querySelector('.studio-stage canvas'), d=c.getContext('2d').getImageData(0,0,c.width,c.height).data; return new Set(d).size > 8; })()`), true, 'The phone preview draws');
        await js("document.querySelector('.ste-clip[data-index=\"1\"]').scrollIntoView({ block: 'center', inline: 'center' })"); await pause(200);
        await tap({ x: (await box('.ste-clip[data-index="1"]')).cx, y: (await box('.ste-clip[data-index="1"]')).cy });
        assert.equal(await js("document.querySelector('.ste-inspector-head h3').textContent"), 'Beat 2 of 3', 'A tap selects on a phone');
        await js("scrollTo(0, 0); document.querySelector('.studio-view')?.closest('[class*=view], main')?.scrollTo?.(0, 0)");
      }
    }

    // A scene beat: the inspector form edits cast, setting, shot, props and camera, and undo takes it back.
    await win.loadURL(base + '/#/studio/' + sceneId); await wait("!!document.querySelector('.studio-stage canvas') && !!document.querySelector('[data-scene-form]')");
    await devtools();
    await wait("!!document.querySelector('.ste-wave[data-wave=peaks]')");
    // Pack B's 3D shots preview live: the app page maps three.js with its hashed import map under the real policy.
    assert.equal(await js("document.querySelector('script[type=importmap]')?.textContent"), '{"imports":{"three":"/static/vendor/three/three.module.js"}}');
    assert.equal(await js("document.querySelector('.ste-preview-note').textContent"), '', 'No stand-in note: the 3D shots draw in three.js');
    assert.deepEqual(await js('window.__csp || []'), [], 'Nothing refused by the page policy');
    assert.equal(await js("document.querySelectorAll('.ste-bed').length"), 3, 'A music lane under every beat');
    // A lane's colour is read once per redraw, not once per clip: each read styled the page again (2026-12-22).
    assert.deepEqual(await js(`(async () => {
      const { createTimeline } = await import('/static/js/studioTimeline.js'), M = await import('/static/js/studioEditorModel.js');
      const real = window.getComputedStyle; let reads = 0;
      const p = { fps: 30, beats: Array.from({ length: 12 }, (_, i) => ({ id: 'b' + i, kind: 'title', text: 'Beat ' + i, bars: 1 })), music: { mood: 'calm', volume: .5 } };
      const list = p.beats.map((b, i) => ({ index: i, id: b.id, kind: b.kind, label: b.text, start: i * 2, seconds: 2, narrated: false }));
      const tl = createTimeline({}); const node = tl.node; document.body.append(node);
      window.getComputedStyle = (n, ...rest) => { if (n === node) reads++; return real(n, ...rest); };
      try { tl.update({ p, list, spans: [], music: p.music, zoom: 40, total: 24, time: 0, selected: 0, comments: [], marks: [], sounds: [] }); return [node.querySelectorAll('.ste-bed').length, reads]; }
      finally { window.getComputedStyle = real; node.remove(); }
    })()`), [12, 1], 'Twelve music clips, one read of their colour');
    assert.equal(await js("document.querySelectorAll('.ste-guide[data-guide=captions]').length"), 1, 'A narrated video shows its caption band');
    assert.ok(await js("document.querySelector('.ste-clip.narrated').getAttribute('aria-label').includes('Length set by its narration') && !document.querySelector('.ste-clip.narrated .ste-trim')"), 'A narrated beat is not trimmed by hand');
    // Step 7: word captions. The style is a project choice; narrating finds the word times, and the preview lights the word.
    await tab('project');
    await wait("!!document.querySelector('[aria-label=\"Caption style\"]')");
    await js("(() => { const s = document.querySelector('[aria-label=\"Caption style\"]'); s.value = 'box'; s.dispatchEvent(new Event('change', { bubbles: true })); })()");
    await wait("document.querySelector('.studio-editor-top [role=status]').textContent==='Saved'");
    assert.equal(writes.filter(w => w.path === `/api/videos/${sceneId}` && w.method === 'PUT').at(-1).body.narration.caption_style, 'box', 'The caption style is saved on the narration');
    await click('Narrate and align words');
    await wait("document.querySelector('[data-caption-status]')?.textContent.startsWith('1 of 1 lines have word times')");
    await js("document.querySelector('[data-group=captions]').scrollIntoView({ block: 'center' })");
    // The preview lights the word being said: at 1.0 s, the fourth word ("a clear day" fixture times).
    await blur(); await press('Home'); for (let i = 0; i < 30; i++) await press('ArrowRight');
    await pause(300); await capture('desktop-captions');
    await tab('beat');
    await wait("document.querySelector('.ste-member strong')?.textContent === '1. Pip'");
    const sceneEdit = async (label, value) => js(`(() => { const n=document.querySelector('[aria-label=${JSON.stringify(label)}]'); if (n.type === 'checkbox') n.checked = value; else n.value = ${JSON.stringify(value)}; n.dispatchEvent(new Event(n.tagName === 'SELECT' || n.type === 'checkbox' ? 'change' : 'input', { bubbles: true })); })()`);
    const lastScene = () => writes.filter(w => w.path === `/api/videos/${sceneId}` && w.method === 'PUT').at(-1)?.body.beats[0].scene;
    await sceneEdit('Setting', 'lab'); await sceneEdit('Shot', 'close'); await sceneEdit('Expression of character 1', 'happy'); await sceneEdit('Action of character 1', 'wave');
    await js("document.querySelector('[aria-label=\"Character 1 speaks the narration\"]').click()");
    await sceneEdit('Position of character 1', '0.3');
    await js("[...document.querySelectorAll('[data-scene-form] button')].find(b => b.textContent === 'Add a prop').click()"); await pause(100);
    await sceneEdit('Prop 1', 'atom'); await sceneEdit('Prop 1 size', '0.2');
    await sceneEdit('Camera', 'push');
    await wait("document.querySelector('.studio-editor-top [role=status]').textContent==='Saved'");
    assert.deepEqual(lastScene(), { setting: 'lab', shot: 'close', cast: [{ character: pipId, x: .3, view: 'front', expression: 'happy', action: 'wave', facing: 'right', speaking: true }],
      props: [{ icon: 'atom', x: .5, y: .3, size: .2, float: false }] }, 'The form writes the schema');
    assert.equal(sceneProject.beats[0].camera, 'push');
    await capture('desktop-scene');
    await blur(); for (let n = 0; n < 4; n++) await press('z', 'ctrl');
    await wait("document.querySelector('.studio-editor-top [role=status]').textContent==='Saved'");
    assert.equal(sceneProject.beats[0].camera, undefined, 'Undo takes back the camera');
    assert.equal(lastScene().props.length, 0, 'and the prop');
    assert.equal(await js("document.querySelector('[aria-label=\"Setting\"]').value"), 'lab', 'Earlier edits stay');
    await press('z', 'shift', 'ctrl'); await wait("document.querySelector('.studio-editor-top [role=status]').textContent==='Saved'");
    assert.equal(lastScene().props.length, 1, 'Redo brings the prop back');
    // The project's cast: the account's characters, each pinned to a version.
    await tab('project');
    await wait("!!document.querySelector('[aria-label=\"Add a character to the cast\"] option[value=bbbbbbbbbbbb]')");
    assert.equal(await js("document.querySelector('[aria-label=\"Remove Pip from the cast\"]').disabled"), true, 'A cast member a scene shows cannot be removed');
    await sceneEdit('Add a character to the cast', 'bbbbbbbbbbbb');
    await wait("document.querySelector('.studio-editor-top [role=status]').textContent==='Saved'");
    assert.deepEqual(sceneProject.cast, [{ character: pipId, version: 1 }, { character: 'cccccccccccc', version: 1 }, { character: 'bbbbbbbbbbbb', version: 1 }]);
    assert.ok(await js("document.querySelector('[data-group=renderer]').textContent.includes('Blender (not installed)')"), 'The 3D renderer choice says Blender is not installed');
    await tab('beat');
    await js("[...document.querySelectorAll('[data-scene-form] button')].find(b => b.textContent === 'Add a character').click()"); await pause(150);
    assert.equal(await js("document.querySelectorAll('[data-member]').length"), 2, 'The new cast member can join the scene');
    assert.equal(await js("[...document.querySelectorAll('[data-scene-form] select')].filter(n => (n.getAttribute('aria-label') || '').startsWith('Character ')).some(n => [...n.options].some(o => o.value === 'cccccccccccc'))"), false, 'A scene offers no 3D character');
    // A Pack B stage beat: its own form (set, shot, 3D cast, people, props, labels), no raw JSON.
    await js("document.querySelector('.ste-clip[data-index=\"2\"]').click()"); await wait("!!document.querySelector('[data-stage-form]')");
    assert.equal(await js("!!document.querySelector('[aria-label=\"Stage as JSON\"]')"), false, 'No raw JSON for stage beats');
    await wait("document.querySelector('[data-stage-member] strong')?.textContent === '1. Pip 3D'");
    const lastStage = () => writes.filter(w => w.path === `/api/videos/${sceneId}` && w.method === 'PUT').at(-1)?.body.beats[2].stage;
    await sceneEdit('Stage set', 'night'); await sceneEdit('Stage shot', 'close'); await sceneEdit('Facing of 3D character 1', 'left');
    await js("document.querySelector('[aria-label=\"3D character 1 reacts\"]').click()"); await pause(100);
    await sceneEdit('When 3D character 1 reacts, seconds into the shot', '1.5');
    await sceneEdit('Stand-in people', '2');
    await js("[...document.querySelectorAll('[data-stage-form] button')].find(b => b.textContent === 'Add a 3D prop').click()"); await pause(100);
    await sceneEdit('Colour of 3D prop 1', '2');
    await js("[...document.querySelectorAll('[data-stage-form] button')].find(b => b.textContent === 'Add a label').click()"); await pause(100);
    await sceneEdit('Label 1 floats over', 'p1'); await sceneEdit('Label 1 text', '5 h 40 m'); await sceneEdit('Label 1 line under it', 'slept last night');
    await wait("document.querySelector('.studio-editor-top [role=status]').textContent==='Saved'");
    assert.deepEqual(lastStage(), { set: 'night', shot: 'close', pedestal: false,
      cast: [{ character: 'cccccccccccc', x: 0, expression: 'neutral', action: 'idle', facing: 'left', speaking: false, react: { at: 1.5, expression: 'surprised' } }],
      people: { count: 2, seed: 0 }, props: [{ shape: 'ball', x: -.7, depth: .5, size: .4, color: 2 }], labels: [{ over: 'p1', text: '5 h 40 m', sub: 'slept last night', at: 0 }] }, 'The stage form writes the schema');
    await sceneEdit('Stand-in people', '1'); await pause(100);
    await wait("document.querySelector('.studio-editor-top [role=status]').textContent==='Saved'");
    assert.equal(lastStage().labels.length, 0, 'A label over a person who left goes too');
    // The stage shot draws in 3D in the preview: its frame has the lavender set and shading, not a flat stand-in card.
    await js("document.querySelector('.ste-clip[data-index=\"2\"]').click()"); await pause(600);
    const stagePixels = await js(`(() => { const c = document.querySelector('.studio-stage canvas'), g = c.getContext('2d'), d = g.getImageData(0, 0, c.width, c.height).data, seen = new Set();
      for (let i = 0; i < d.length; i += 4 * 997) seen.add((d[i] >> 4) + ',' + (d[i + 1] >> 4) + ',' + (d[i + 2] >> 4)); return seen.size; })()`);
    assert.ok(stagePixels > 30, 'The 3D shot has shading in the preview (' + stagePixels + ' colours sampled)');
    fs.writeFileSync(path.join(output, 'desktop-stage-canvas.png'), Buffer.from((await js("document.querySelector('.studio-stage canvas').toDataURL('image/png')")).split(',')[1], 'base64'));
    await capture('desktop-stage');
    await noOverflow(); await labels();
    win.setContentSize(390, 1000); await pause(400); await noOverflow(); await labels(); await capture('phone-stage');
    win.setContentSize(1440, 1000); await pause(300);
    await js("document.querySelector('.ste-clip[data-index=\"0\"]').click()"); await wait("!!document.querySelector('[data-scene-form]')");
    await noOverflow(); await labels();
    win.setContentSize(390, 1000); await pause(400); await noOverflow(); await labels(); await capture('phone-scene');
    win.setContentSize(1440, 1000); await pause(300);

    // Polish for 2.3.0: Pack C's voxel beat and Pack C classic's story beat have their own forms, edited here with real
    // DevTools mouse and keyboard input. Opening them changes nothing; every edit writes exactly the schema.
    {
      const label = text => `[aria-label=${JSON.stringify(text)}]`;
      const focusOn = async text => js(`(() => { const n = document.querySelector(${JSON.stringify(label(text))}); n.scrollIntoView({ block: 'center' }); n.focus(); return document.activeElement === n; })()`);
      const realClick = async selector => { await js(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: 'center' })`); await pause(60); const b = await box(selector); await tap({ x: b.cx, y: b.cy }); };
      // A select picked with the arrow keys (a closed select on Windows changes its value and fires change on each key).
      const choose = async (text, value) => {
        for (let n = 0; n < 40; n++) {
          const [now, target] = await js(`(() => { const s = document.querySelector(${JSON.stringify(label(text))}); return [s.selectedIndex, [...s.options].findIndex(o => o.value === ${JSON.stringify(value)})]; })()`);
          assert.ok(target >= 0, `${text} offers ${value}`);
          if (now === target) return;
          assert.ok(await focusOn(text), `${text} takes focus`);
          await press(target > now ? 'ArrowDown' : 'ArrowUp'); await pause(40);
        }
        throw Error(`Could not choose ${value} in ${text}`);
      };
      const clickButton = async (scope, text) => { await js(`[...document.querySelectorAll(${JSON.stringify(scope + ' button')})].find(b => b.textContent === ${JSON.stringify(text)}).dataset.hit = '1'`); await realClick('[data-hit="1"]'); await js(`document.querySelector('[data-hit]')?.removeAttribute('data-hit')`); };
      const typeInto = async (text, value) => {
        await realClick(label(text)); await press('a', 'ctrl'); await press('Backspace');
        if (value) await debug.sendCommand('Input.insertText', { text: value });
        await pause(80);
      };
      const nudge = async (text, key, times) => { assert.ok(await focusOn(text)); for (let n = 0; n < times; n++) await press(key); };
      const voxSaved = () => wait("document.querySelector('.studio-editor-top [role=status]').textContent==='Saved'");
      const voxPuts = () => writes.filter(w => w.path === `/api/videos/${voxId}` && w.method === 'PUT');
      const lastVox = () => voxPuts().at(-1)?.body;
      const pickBeat = async index => { await realClick(`.ste-clip[data-index="${index}"]`); await pause(250); };
      await win.loadURL(base + '/#/studio/' + voxId); await wait("!!document.querySelector('.studio-stage canvas') && !!document.querySelector('[data-voxel-form]')");
      await devtools(); await blur();
      await wait("document.querySelector('[data-voxel-member] strong')?.textContent === '1. Pip Block'");
      assert.equal(await js("!!document.querySelector('[aria-label=\"Blocky world as JSON\"], [aria-label=\"Story shot as JSON\"]')"), false, 'No raw JSON for voxel or story beats');
      // Round trip: opening each beat in its form writes nothing.
      await pickBeat(1); await wait("!!document.querySelector('[data-story-form]')");
      await wait("document.querySelector('[data-story-member] strong')?.textContent === '1. Rook'");
      await pickBeat(2); await wait("document.querySelector('[data-story-member] strong')?.textContent === '1. Fenn'");
      assert.ok(await js("!!document.querySelector('[aria-label=\"Hold without a line\"]') && !document.querySelector('[aria-label=\"Speaker\"]')"), 'A held story shot shows its hold, not a speaker');
      await pickBeat(0); await wait("!!document.querySelector('[data-voxel-form]')"); await pause(1200);
      assert.equal(voxPuts().length, 0, 'Opening the voxel and story beats in their forms changes nothing');
      assert.deepEqual(voxProject, voxOriginal, 'The video is exactly as stored');
      // The pickers offer only the characters each look casts.
      const pickerIds = text => js(`[...document.querySelector(${JSON.stringify(label(text))}).options].map(o => o.value)`);
      assert.deepEqual(await pickerIds('Blocky character 1'), [blockPip], 'A pastel voxel beat casts blocky characters only');

      // The voxel form, by real input.
      await choose('Voxel world', 'village'); await choose('Voxel time of day', 'night');
      await typeInto('World variation', '42');
      await choose('Expression of blocky character 1', 'surprised');
      await realClick(label('Blocky character 1 speaks the narration'));
      await nudge('Position of blocky character 1', 'ArrowRight', 10);
      await choose('Voxel prop 1', 'star');
      await clickButton('[data-voxel-form]', 'Add a voxel prop');
      await wait("document.querySelectorAll('[data-voxel-prop]').length === 2");
      await typeInto('Label 1 text', '4%');
      await voxSaved();
      assert.deepEqual(lastVox().beats[0], { ...voxelBeat, voxel: { world: 'village', time: 'night', shot: 'medium', seed: 42,
        cast: [{ character: blockPip, x: -.1, expression: 'surprised', action: 'wave', facing: 'camera', speaking: true }], people: { count: 1, seed: 3 },
        props: [{ kind: 'star', x: .6, depth: .4 }, { kind: 'lantern', x: .7, depth: .5 }], labels: [{ over: 'c0', text: '4%', sub: 'salt', at: .5 }] } }, 'The voxel form writes the schema');
      assert.deepEqual(lastVox().beats.slice(1), storyBeats, 'and leaves the story beats alone');
      // The classic look casts block characters (stored as look: classic); back to pastel drops the field again.
      await choose('Voxel look', 'classic'); await voxSaved();
      assert.equal(lastVox().beats[0].voxel.look, 'classic');
      assert.deepEqual(await pickerIds('Blocky character 1'), [blockPip, rookId, fennId], 'The classic look offers block characters');
      await capture('desktop-voxel'); await noOverflow(); await labels();
      for (const [sel, name] of [['[data-voxel-member]', 'desktop-voxel-cast'], ['[data-voxel-prop]', 'desktop-voxel-props']]) { await js(`document.querySelector('${sel}').scrollIntoView({ block: 'start' })`); await capture(name); }
      await choose('Voxel look', 'pastel'); await voxSaved();
      assert.equal('look' in lastVox().beats[0].voxel, false, 'The pastel look is the default and is not stored');

      // The story form, by real input.
      await pickBeat(1); await wait("!!document.querySelector('[data-story-form]')");
      assert.deepEqual(await pickerIds('Story character 1'), [rookId], 'A story beat casts block characters only (the free ones)');
      assert.deepEqual(await pickerIds('Speaker'), [rookId, fennId]);
      assert.equal(await js("document.querySelector('[aria-label=\"Story character 1 faces\"]').value"), 'angle', 'A face angle shows as an angle');
      assert.equal(await js("document.querySelector('[aria-label=\"Story character 1 face angle\"]').value"), '25');
      assert.equal(await js("document.querySelector('[aria-label=\"Change 1 of story character 1 at, seconds after the word\"]').value"), '0.2', 'A change some seconds after its word');
      await choose('Story place', 'beach');
      await choose('Pose of story character 1', 'flail'); await choose('Mood of story character 2', 'angry');
      await realClick(label('Flashback'));
      await typeInto('Key words', 'edge, help');
      await choose('Shot 2 size', 'top'); await choose('Shot 2 cuts at', 'w5');
      await choose('Effect 1', 'splat'); await choose('Sound 1', 'boom');
      await clickButton('[data-story-form]', 'Add a shot');
      await wait("document.querySelectorAll('[data-story-shot]').length === 3");
      await realClick(label('Add a change to story character 2'));
      await wait("!!document.querySelector('[data-story-change=\"2.1\"]')");
      await choose('Speaker', fennId);
      await typeInto('Gap after the line', '0.5');
      await voxSaved();
      const st = storyBeats[0], s = st.story;
      assert.deepEqual(lastVox().beats[1], { ...st, speaker: fennId, gap: .5, flashback: true, story: { ...s, place: 'beach',
        cast: [{ ...s.cast[0], pose: 'flail' }, { ...s.cast[1], mood: 'angry', changes: [{ at: { word: 0 }, mood: 'shocked' }] }],
        shots: [s.shots[0], { ...s.shots[1], shot: 'top', at: { word: 5 } }, { shot: 'close', on: 1, at: { word: 4 }, push: .3 }],
        fx: [{ ...s.fx[0], kind: 'splat' }], sfx: [{ kind: 'boom', at: { word: 0 } }], keys: ['edge', 'help'] } }, 'The story form writes the schema, keeping what it does not show');
      await capture('desktop-story'); await noOverflow(); await labels();
      for (const [sel, name] of [['[data-story-member]', 'desktop-story-cast'], ['[data-story-member="2"]', 'desktop-story-cast-2'], ['[data-story-shot]', 'desktop-story-shots'], ['[data-story-fx]', 'desktop-story-effects']]) { await js(`document.querySelector('${sel}').scrollIntoView({ block: 'start' })`); await capture(name); }
      win.setContentSize(390, 1000); await pause(400); await noOverflow(); await labels(); await capture('phone-story');
      win.setContentSize(1440, 1000); await pause(300);
      // A held shot given a line gets a speaker (the first block character on it) and loses its hold; clearing the line
      // gives the hold back.
      await pickBeat(2); await wait("!!document.querySelector('[aria-label=\"Hold without a line\"]')");
      await typeInto('Narration (the line spoken over this beat)', 'Back then.');
      await wait("!!document.querySelector('[aria-label=\"Speaker\"]')"); await voxSaved();
      assert.equal(await js("document.activeElement?.getAttribute('aria-label')"), 'Narration (the line spoken over this beat)', 'The line keeps its focus');
      assert.deepEqual((({ say, speaker, hold, gap }) => ({ say, speaker, hold, gap }))(lastVox().beats[2]), { say: 'Back then.', speaker: fennId, hold: undefined, gap: undefined });
      await typeInto('Narration (the line spoken over this beat)', '');
      await wait("!!document.querySelector('[aria-label=\"Hold without a line\"]')"); await voxSaved();
      assert.deepEqual((({ say, speaker, hold, gap }) => ({ say, speaker, hold, gap }))(lastVox().beats[2]), { say: undefined, speaker: undefined, hold: 1.2, gap: undefined });
      await pickBeat(0); await wait("!!document.querySelector('[data-voxel-form]')");
      win.setContentSize(390, 1000); await pause(400); await noOverflow(); await labels(); await capture('phone-voxel');
      win.setContentSize(1440, 1000); await pause(300);

      // The Cinematic film pack's Shot form: opening it writes nothing; real input writes exactly the shot schema.
      const filmPuts = () => writes.filter(w => w.path === `/api/videos/${filmId}` && w.method === 'PUT');
      await win.loadURL(base + '/#/studio/' + filmId); await wait("!!document.querySelector('.studio-stage canvas') && !!document.querySelector('[data-shot-form]')");
      await devtools(); await blur(); await pause(1200);
      assert.equal(filmPuts().length, 0, 'Opening a film shot in its form changes nothing');
      assert.equal(await js("document.querySelector('[aria-label=\"Shot subject\"]').value"), 'hand');
      const filmWrote = async test => { for (let n = 0; n < 100 && !test(filmPuts().at(-1)?.body.beats[0].shot); n++) await pause(100); assert.ok(test(filmPuts().at(-1)?.body.beats[0].shot), 'The shot was saved'); };
      await choose('Shot environment', 'galaxy'); await filmWrote(s => s?.environment === 'galaxy');
      await realClick(label('Set the camera path by hand')); await wait("document.querySelectorAll('[data-shot-key]').length === 2");
      await clickButton('[data-shot-form]', 'Add a camera key'); await wait("document.querySelectorAll('[data-shot-key]').length === 3");
      await choose('Key 2 ease', 'inout');
      await choose('Shot transition', 'match');
      await filmWrote(s => s?.into_next === 'match' && s.camera?.[1]?.ease === 'inout');
      const shot = filmPuts().at(-1).body.beats[0].shot;
      assert.equal(shot.environment, 'galaxy'); assert.equal(shot.into_next, 'match'); assert.equal(shot.seed, 3);
      assert.deepEqual(shot.camera.map(k => [k.at, k.ease]), [[0, 'linear'], [.5, 'inout'], [1, 'linear']], 'The camera path is three keys in order');
      assert.ok(shot.camera.every(k => k.pos.length === 3 && k.look.length === 3 && k.lens >= 12 && k.fstop >= .7));
      assert.deepEqual(filmPuts().at(-1).body.beats[1], filmBeats[1], 'and leaves the other shot alone');
      await capture('desktop-shot'); await noOverflow(); await labels();
      win.setContentSize(390, 1000); await pause(400); await noOverflow(); await labels(); await capture('phone-shot');
      win.setContentSize(1440, 1000); await pause(300);
    }

    // S7, the shot list: one card per shot (thumbnail drawn from the shot, timing, camera, hand-off), V to switch, a card
    // opens its shot, reorder, Regenerate makes the shot's own video; the preview plays the real soundtrack in sync.
    {
      const reelPuts = () => writes.filter(w => w.path === `/api/videos/${reelId}` && w.method === 'PUT');
      await win.loadURL(base + '/#/studio/' + reelId); await wait("!!document.querySelector('.studio-stage canvas') && !!document.querySelector('.ste-tab[data-tab=shots]')");
      await devtools(); await blur(); await pause(300);
      await press('v');
      await wait("document.querySelector('.ste-tab[data-tab=shots]').getAttribute('aria-selected')==='true' && !document.querySelector('.ste-shots').hidden");
      assert.equal(await js("document.querySelector('.ste-preview-panel').hidden"), true, 'V swaps the preview for the shot list');
      assert.equal(await js("document.querySelectorAll('.ste-shot').length"), reelProject.beats.length, 'One card per shot');
      assert.ok(await js(`document.querySelector('.ste-shots-count').textContent.startsWith('${reelProject.beats.length} shots')`));
      // The thumbnails are drawn from each shot by the same engine, one at a time, and kept.
      await wait(`document.querySelectorAll('.ste-shot-thumb[data-thumb=ready] img').length === ${reelProject.beats.length}`, 1800);
      assert.ok(await js("[...document.querySelectorAll('.ste-shot-thumb img')].every(i => i.src.startsWith('data:image/jpeg') && i.naturalWidth === 384 && i.naturalHeight === 216)"), 'Real 16:9 thumbnails');
      assert.ok(await js("new Set([...document.querySelectorAll('.ste-shot-thumb img')].map(i => i.src)).size >= 5"), 'Different shots, different thumbnails');
      const facts = await js("[...document.querySelectorAll('.ste-shot')].map(c => Object.fromEntries([...c.querySelectorAll('dd')].map(d => [d.dataset.fact, d.textContent])))");
      assert.ok(facts[0].time.startsWith('0:00.0 to 0:0'), 'Shot 1 starts at the top: ' + facts[0].time);
      assert.equal(facts[1].time.split(' to ')[0], facts[0].time.split(' to ')[1].split(' ')[0], 'Each shot starts where the last one ends');
      assert.ok(facts.every(f => /mm, f\/[\d.]+/.test(f.camera)), 'Every film card names its lens and f-stop');
      assert.equal(facts.at(-1).into, 'Ends the video');
      const into = reelProject.beats[0].shot.into_next;
      assert.ok(into === 'cut' ? facts[0].into === 'Cut' : facts[0].into.toLowerCase().includes({ 'fade-black': 'fade', zoomblur: 'zoom', particles: 'particle', match: 'match' }[into] || into), 'The hand-off: ' + facts[0].into);
      await wait("document.querySelector('[data-shots-route]').textContent.includes('Workprint: 960 x 540 at 30 frames a second; 3D shots drawn by three.js')");
      await capture('desktop-shotlist-film'); await noOverflow(); await labels();
      // A card opens its shot in the Beat form.
      await js("document.querySelectorAll('.ste-shot-pick')[2].click()"); await pause(250);
      assert.equal(await js("document.querySelector('.ste-tab[data-tab=beat]').getAttribute('aria-selected')"), 'true');
      assert.ok(await js("!!document.querySelector('[data-shot-form]')"), 'The film shot form is open');
      assert.ok(await js("document.querySelector('.ste-shot[data-index=\"2\"]').classList.contains('selected')"), 'The opened card is marked');
      assert.equal(reelPuts().length, 0, 'Opening shots writes nothing');
      // Regenerate: the thumbnail is drawn again and the shot's own video is made, with its progress, then offered.
      const second = reelProject.beats[1].id;
      await js("document.querySelector('.ste-shot[data-index=\"1\"] [data-regenerate]').click()");
      await wait(`!!document.querySelector('.ste-shot[data-index="1"] .ste-shot-video[data-segment=making]')`);
      const ask = writes.filter(w => w.path === `/api/videos/${reelId}/shots/${second}/render`);
      assert.equal(ask.length, 1, 'Regenerate asks for that shot\'s video'); assert.equal(ask[0].body.aspect, '16:9');
      assert.equal(await js("document.querySelector('.ste-shot[data-index=\"1\"] [data-regenerate]').disabled"), true, 'One at a time per shot');
      await capture('desktop-shotlist-making');
      await wait("document.querySelector('.ste-shot[data-index=\"1\"] .ste-shot-video')?.dataset.segment === 'current'", 400);
      assert.equal(await js("document.querySelector('.ste-shot[data-index=\"1\"] .ste-shot-thumb').dataset.thumb"), 'ready', 'Its thumbnail was drawn again');
      await js("[...document.querySelectorAll('.ste-shot[data-index=\"1\"] button')].find(b => b.textContent === 'Play its video').click()");
      await wait("!document.querySelector('.ste-shot[data-index=\"1\"] .ste-shot-player').hidden && document.querySelector('.ste-shot[data-index=\"1\"] .ste-shot-player').src.includes('/shots/16-9-')");
      await js("document.querySelector('.ste-shot[data-index=\"1\"] .ste-shot-player').pause()");
      await capture('desktop-shotlist-segment');
      // Reorder from the cards: Later, then Alt + Up on the moved card. The thumbnails are not drawn again.
      const order = () => reelPuts().at(-1)?.body.beats.map(b => b.id);
      const ids = reelProject.beats.map(b => b.id);
      await js("[...document.querySelectorAll('.ste-shot[data-index=\"0\"] button')].find(b => b.textContent === 'Later').click()");
      for (let n = 0; n < 100 && order()?.[1] !== ids[0]; n++) await pause(100);
      assert.deepEqual(order().slice(0, 2), [ids[1], ids[0]], 'Later moves the shot one place on');
      assert.equal(await js("document.querySelectorAll('.ste-shot-thumb[data-thumb=ready]').length"), reelProject.beats.length, 'Moved cards keep their thumbnails');
      await js("document.querySelector('.ste-shot[data-index=\"1\"] .ste-shot-pick').focus()");
      // The cards are drawn again after a save: the focused card keeps the keyboard, so a slow press still moves it.
      await js("window.__steCard = document.querySelector('.ste-shot[data-index=\"1\"]')");
      for (let n = 0; n < 20 && await js("window.__steCard.isConnected"); n++) await pause(100);
      assert.equal(await js("document.activeElement?.matches?.('.ste-shot[data-index=\"1\"] .ste-shot-pick')"), true, 'The moved card keeps the focus when the cards are drawn again');
      await press('ArrowUp', 'alt');
      for (let n = 0; n < 100 && order()?.[0] !== ids[0]; n++) await pause(100);
      assert.deepEqual(order(), ids, 'Alt + Up moves it back');
      // Phone width: cards stack, nothing sideways, every control labelled.
      win.setContentSize(390, 1000); await pause(400); await noOverflow(); await labels();
      await js("document.querySelector('.ste-shots').scrollIntoView()"); await capture('phone-shotlist-film');
      win.setContentSize(1440, 1000); await pause(300);
      // Back to the preview (V) and play: the soundtrack plays with the picture and follows the playhead.
      await blur(); await press('v');
      await wait("document.querySelector('.ste-tab[data-tab=preview]').getAttribute('aria-selected')==='true'");
      await wait("!!document.querySelector('.ste-sound')?.dataset.soundKey && document.querySelector('.ste-sound').readyState >= 3", 400);
      assert.equal(await js("document.querySelector('.ste-sound-toggle').getAttribute('aria-pressed')"), 'true', 'Sound is on');
      await blur(); await press(' ');
      await wait("!document.querySelector('.ste-sound').paused", 200);
      await pause(1500);
      const drift = await js("Math.abs(document.querySelector('.ste-sound').currentTime - Number(document.querySelector('.ste-playhead').getAttribute('aria-valuenow')))");
      assert.ok(drift < .3, 'Sound and picture together: ' + drift);
      assert.ok(await js("document.querySelector('.ste-sound').currentTime > 1"), 'The sound is playing on');
      await blur(); await press(' '); await pause(200);
      assert.equal(await js("document.querySelector('.ste-sound').paused"), true, 'Stopping the preview stops the sound');
      // Sound off: playing stays silent.
      await js("document.querySelector('.ste-sound-toggle').click()"); await blur(); await press(' '); await pause(500);
      assert.equal(await js("document.querySelector('.ste-sound').paused"), true, 'Sound off plays silent');
      await blur(); await press(' '); await js("document.querySelector('.ste-sound-toggle').click()");
      assert.deepEqual(await js('window.__csp || []'), [], 'Nothing refused by the page policy');

      // A 2.5D world video told by role figures: the world cards describe each camera key; unspoken lines are named.
      await win.loadURL(base + '/#/studio/' + worldId); await wait("!!document.querySelector('.studio-stage canvas') && !!document.querySelector('.ste-tab[data-tab=shots]')");
      await devtools(); await blur(); await tab('shots');
      assert.equal(await js("document.querySelectorAll('.ste-shot[data-kind=world]').length"), worldBeats.length);
      await wait(`document.querySelectorAll('.ste-shot-thumb[data-thumb=ready] img').length === ${worldBeats.length}`, 1800);
      assert.ok(await js("[...document.querySelectorAll('.ste-shot-thumb img')].every(i => i.naturalWidth === 216 && i.naturalHeight === 384)"), 'Real 9:16 thumbnails');
      assert.equal(await js("document.querySelector('.ste-shot [data-fact=camera]').textContent"), 'Wide dolly, then medium orbit, then close push');
      assert.equal(await js("document.querySelectorAll('.ste-shot [data-fact=into]')[1].textContent"), 'Whip pan');
      assert.ok(await js("document.querySelector('.ste-shot').textContent.includes('2.5D world')"));
      await wait("document.querySelector('.ste-sound-note')?.textContent.includes('not spoken yet')", 400);
      await capture('desktop-shotlist-world'); await noOverflow(); await labels();
      win.setContentSize(390, 1000); await pause(400); await noOverflow(); await labels();
      await js("document.querySelector('.ste-shots').scrollIntoView()"); await capture('phone-shotlist-world');
      win.setContentSize(1440, 1000); await pause(300);
      await tab('preview');
      assert.equal(writes.filter(w => w.path === `/api/videos/${worldId}` && w.method === 'PUT').length, 0, 'Looking at the world shots writes nothing');
    }

    // Steps 3 and 4: tracks and clips on the timeline, the clip inspector, sounds, then Ask Kairos with comment pins,
    // an applied run with its own undo, and a dry run applied after a look.
    await win.loadURL(base + '/#/studio/' + trackId); await wait("!!document.querySelector('.studio-stage canvas') && document.querySelectorAll('.ste-clip').length===3");
    await devtools(); await blur();
    const lastTracks = () => writes.filter(w => w.path === `/api/videos/${trackId}` && w.method === 'PUT').at(-1)?.body.tracks;
    const tX = async t => { const content = await box('.ste-tl-content'), pps = await js("parseFloat(document.querySelector('.ste-clip[data-index=\"1\"]').style.left) / 4"); return content.x + t * pps; };
    const tpps = (await tX(1)) - (await tX(0));
    const rulerBox = await box('.ste-lane.ste-ruler');
    await tap({ x: await tX(1), y: rulerBox.cy });
    await js("document.querySelector('[aria-label=\"Add a text clip at the playhead\"]').click()"); await pause(150);
    await wait("document.querySelectorAll('.ste-tclip').length===1 && document.querySelectorAll('.ste-lane.ste-olane').length===1");
    assert.equal(await js("document.querySelector('.ste-tab[data-tab=beat]').textContent"), 'Clip', 'The inspector shows the clip');
    assert.equal(await js("document.querySelector('[data-clip-form] h3').textContent"), 'Text clip k1');
    assert.equal(await js("!!document.querySelector('.ste-selbox[data-guide=clip]')"), true, 'The clip is outlined on the preview');
    await edit('Clip text', 'Hello layers'); await saved();
    assert.deepEqual((({ id, kind, start, in: i, out, text }) => ({ id, kind, start: Math.round(start * 10) / 10, in: i, out, text }))(lastTracks()[0].clips[0]), { id: 'k1', kind: 'text', start: 1, in: 0, out: 3, text: 'Hello layers' }, 'A new text clip at the playhead');
    // Drag along the lane (Shift: no snapping), then trim each edge.
    let clipBox = await box('.ste-tclip[data-clip=k1]');
    await drag({ x: clipBox.cx, y: clipBox.cy }, { x: clipBox.cx + tpps, y: clipBox.cy }, MODS.shift); await saved();
    assert.ok(Math.abs(lastTracks()[0].clips[0].start - 2) < .05, 'Dragged one second later');
    clipBox = await box('.ste-tclip[data-clip=k1] .ste-ctrim.right');
    await drag({ x: clipBox.cx, y: clipBox.cy }, { x: clipBox.cx + tpps / 2, y: clipBox.cy }, MODS.shift); await saved();
    assert.ok(Math.abs(lastTracks()[0].clips[0].out - 3.5) < .1, 'Right edge trimmed half a second longer: ' + JSON.stringify(lastTracks()[0].clips[0]));
    clipBox = await box('.ste-tclip[data-clip=k1] .ste-ctrim.left');
    await drag({ x: clipBox.cx, y: clipBox.cy }, { x: clipBox.cx + tpps / 2, y: clipBox.cy }, MODS.shift); await saved();
    let k1 = lastTracks()[0].clips[0];
    assert.ok(Math.abs(k1.start - 2.5) < .1 && Math.abs(k1.in - .5) < .1 && Math.abs(k1.out - 3.5) < .1, 'Left edge trimmed: start and in move together: ' + JSON.stringify(k1));
    // Split at the playhead with S.
    await tap({ x: await tX(3.5), y: rulerBox.cy }); await blur(); await press('s'); await saved();
    const parts = lastTracks()[0].clips;
    assert.deepEqual(parts.map(c => c.id), ['k1', 'k1-1'], 'S splits the clip at the playhead');
    assert.ok(Math.abs(parts[1].start - 3.5) < .02 && Math.abs(parts[0].start + parts[0].out - parts[0].in - 3.5) < .02 && Math.abs(parts[1].in - (3.5 - parts[0].start + parts[0].in)) < .02, 'The halves meet at the playhead');
    // A second overlay track, and a clip dragged onto it.
    await js("(() => { const s = document.querySelector('[aria-label=\"Add a track\"]'); s.value = 'overlay'; s.dispatchEvent(new Event('change', { bubbles: true })); })()"); await saved();
    assert.equal(await js("document.querySelectorAll('.ste-lane.ste-olane').length"), 2, 'Two overlay lanes');
    const lane2 = await box('.ste-lane[data-track=t2]'); clipBox = await box('.ste-tclip[data-clip="k1-1"]');
    await drag({ x: clipBox.cx, y: clipBox.cy }, { x: clipBox.cx, y: lane2.cy }, MODS.shift); await saved();
    assert.deepEqual(lastTracks().map(t => [t.id, t.clips.map(c => c.id)]), [['t1', ['k1']], ['t2', ['k1-1']]], 'Dragged between lanes');
    assert.equal(await js("document.querySelector('.ste-tclip[data-clip=\"k1-1\"]').dataset.track"), 't2');
    // Lock and hide.
    await js("document.querySelector('[aria-label=\"Lock track Overlay 1\"]').click()"); await saved();
    assert.equal(lastTracks()[0].locked, true);
    await js("document.querySelector('.ste-tclip[data-clip=k1]').click()"); await pause(120); await blur(); await press('Delete'); await pause(150);
    assert.equal(await js("!!document.querySelector('.ste-tclip[data-clip=k1]')"), true, 'A locked clip is not deleted');
    assert.equal(await js("document.querySelector('[aria-label=\"Clip text\"]').disabled"), true, 'The inspector is read only on a locked track');
    await js("document.querySelector('[aria-label=\"Lock track Overlay 1\"]').click()"); await saved();
    await js("document.querySelector('[aria-label=\"Hide track Overlay 2\"]').click()"); await saved();
    assert.equal(lastTracks()[1].hidden, true); assert.equal(await js("document.querySelector('.ste-lane[data-track=t2]').classList.contains('off')"), true, 'A hidden lane is shaded');
    await js("document.querySelector('[aria-label=\"Hide track Overlay 2\"]').click()"); await saved();
    // Ripple delete closes the gap on the track; undo brings it back.
    await js("document.querySelector('.ste-tclip[data-clip=k1]').click()"); await pause(120);
    await tap({ x: await tX(5), y: rulerBox.cy });
    await js("document.querySelector('[aria-label=\"Add a text clip at the playhead\"]').click()"); await saved();
    assert.deepEqual(lastTracks()[0].clips.map(c => c.id), ['k1', 'k2'], 'A new clip lands on the selected clip\'s track');
    await js("document.querySelector('[aria-label^=\"Ripple delete\"]').click()"); await pause(100);
    await js("document.querySelector('.ste-tclip[data-clip=k1]').click()"); await pause(120); await blur(); await press('Delete'); await saved();
    const k1Length = 3.5 - parts[0].start;
    assert.ok(lastTracks()[0].clips.length === 1 && Math.abs(lastTracks()[0].clips[0].start - (5 - k1Length)) < .03, 'Ripple delete moved the next clip up by the deleted length');
    await press('z', 'ctrl'); await saved();
    assert.deepEqual(lastTracks()[0].clips.map(c => [c.id, Math.round(c.start * 10) / 10]), [['k1', Math.round(parts[0].start * 10) / 10], ['k2', 5]], 'Undo restores both');
    await js("document.querySelector('[aria-label^=\"Ripple delete\"]').click()"); await pause(100);
    // A sound from the video's own files, and an image over the video.
    await js("document.querySelector('.ste-tab[data-tab=assets]').click()"); await pause(150);
    await tap({ x: await tX(.5), y: rulerBox.cy });
    await js("document.querySelector('[aria-label=\"Add Chime at the playhead\"]').click()"); await saved();
    const audio = lastTracks().find(t => t.kind === 'audio');
    assert.deepEqual((({ kind, audio: a, start, in: i, out }) => ({ kind, audio: a, start: Math.round(start * 10) / 10, in: i, out }))(audio.clips[0]), { kind: 'sound', audio: soundAsset, start: .5, in: 0, out: 2.5 }, 'A sound clip at the playhead');
    assert.equal(await js("document.querySelectorAll('.ste-alane .ste-tclip[data-clip-kind=sound] canvas.ste-swave').length"), 1, 'The sound shows its waveform');
    await js(`document.querySelector('[aria-label="Put image ${imageAsset.slice(7, 19)} over the video at the playhead"]').click()`); await saved();
    assert.ok(lastTracks().some(t => t.clips.some(c => c.kind === 'image' && c.image === imageAsset)), 'An image over the video');
    await js("document.querySelector('.ste-tclip[data-clip=k1]').click()"); await pause(150);
    await tap({ x: await tX(3), y: rulerBox.cy }); await pause(300);
    await capture('desktop-tracks');
    await noOverflow(); await labels();

    // Ask Kairos: a comment pinned on the preview, a request about the selected clip, the run and its undo.
    await js("document.querySelector('.ste-tab[data-tab=ask]').click()"); await pause(150);
    await blur(); await press('c');
    assert.equal(await js("document.querySelector('.studio-stage').classList.contains('commenting')"), true, 'C turns on comment mode');
    const frameBox = await box('.ste-frame');
    await tap({ x: frameBox.x + frameBox.w * .3, y: frameBox.y + frameBox.h * .2 });
    await wait("!!document.querySelector('.ste-pin-form textarea')");
    await js("(() => { const t = document.querySelector('.ste-pin-form textarea'); t.value = 'Make this warmer'; document.querySelector('.ste-pin-form button[type=submit]').click(); })()");
    await wait("document.querySelectorAll('.ste-comment').length===1 && !!document.querySelector('.ste-pin[data-pin=m1]') && !!document.querySelector('.ste-pinmark[data-pin=m1]')");
    const pinned = writes.filter(w => w.path === `/api/videos/${trackId}/comments`).at(-1).body;
    assert.ok(Math.abs(pinned.x - .3) < .02 && Math.abs(pinned.y - .2) < .02 && Math.abs(pinned.t - 3) < .05, 'The pin keeps its place and moment');
    assert.ok(pinned.under.includes('clip k1'), 'The pin names what is under it: ' + pinned.under);
    await press('Escape');
    assert.equal(await js("document.querySelector('.studio-stage').classList.contains('commenting')"), false, 'Escape leaves comment mode');
    await capture('desktop-comment-pin');
    await js("document.querySelector('.ste-tclip[data-clip=k1]').click()"); await pause(150);
    await edit('Describe a change', 'Make the greeting warmer');
    await js("document.querySelector('[title=\"Ask Kairos to change the video\"]').click()");
    await wait("!!document.querySelector('.ste-run[data-status=applied]')");
    const asked = asks.at(-1);
    assert.equal(asked.request, 'Make the greeting warmer');
    assert.deepEqual(asked.selection.clips, ['k1'], 'Kairos is told the selected clip'); assert.deepEqual(asked.comments, ['m1'], 'and the pinned comment');
    assert.ok(Number.isFinite(asked.selection.time));
    await wait("document.querySelector('.ste-tclip[data-clip=k1] .ste-clip-label').textContent==='Welcome'");
    assert.ok(await js("document.querySelector('.ste-run[data-status=applied]').textContent.includes('Changed clip k1')"), 'The run lists its change in plain words');
    assert.equal(await js("document.querySelectorAll('.ste-comment').length"), 0, 'The comment it addressed is resolved');
    await js("document.querySelector('.ste-run[data-status=applied]').scrollIntoView({ block: 'center' })"); await capture('desktop-ask-kairos');
    await click("Undo Kairos's change");
    await wait("!!document.querySelector('.ste-run[data-status=undone]') && document.querySelector('.ste-tclip[data-clip=k1] .ste-clip-label').textContent==='Hello layers'");
    // A bigger change waits as a dry run until the person applies it.
    await edit('Describe a change', 'Add many short points');
    await js("document.querySelector('[title=\"Ask Kairos to change the video\"]').click()");
    await wait("!!document.querySelector('.ste-pending .ste-run[data-status=pending]')");
    assert.equal(await js("document.querySelectorAll('.ste-pending .ste-change-list li').length"), 6, 'Every proposed change listed before anything is saved');
    await js("document.querySelector('.ste-pending .ste-run').scrollIntoView({ block: 'center' })"); await capture('desktop-dry-run');
    // The person's changes since Kairos's last turn come back with the next review read.
    review.since = { since: 9, changes: [{ item: 'beat:l2', type: 'beat', change: 'changed', words: 'Changed beat l2 (statement "Clips over beats"): text.' }] };
    await click('Apply these changes');
    await wait("!document.querySelector('.ste-pending .ste-run') && document.querySelector('.ste-clip[data-index=\"0\"]').textContent.includes('Six points')");
    await wait("document.querySelector('.ste-since summary').textContent.includes('(1)')");
    assert.ok(await js("document.querySelector('.ste-since').textContent.includes('Changed beat l2')"), 'The person sees their changes since Kairos last turn');
    // Step 5: the track names read whole and rename in place; the clip moves, snaps, nudges, scales and turns on the
    // preview with real DevTools input; keyframes are added with A, made by a drag at another time, dragged on their row,
    // copied, pasted and deleted.
    assert.equal(await js("(() => { const n = document.querySelector('.ste-head-name[data-track-name=t1]'); return n.scrollWidth <= n.clientWidth + 1; })()"), true, 'The track name reads whole');
    await js("document.querySelector('.ste-head-name[data-track-name=t1]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))");
    await wait("!!document.querySelector('.ste-head-rename')");
    await js("(() => { const i = document.querySelector('.ste-head-rename'); i.value = 'Titles and lower thirds'; })()");
    await js("document.querySelector('.ste-head-rename').focus()"); await press('Enter'); await saved();
    assert.equal(lastTracks()[0].name, 'Titles and lower thirds', 'A track renamed in place');
    assert.equal(await js("document.querySelector('[data-track-head=t1]').title"), 'Titles and lower thirds', 'The full name is the head tip');
    await js("document.querySelector('.ste-tclip[data-clip=k2]').click()"); await pause(150);
    await tap({ x: await tX(5.5), y: rulerBox.cy }); await blur(); await pause(200);
    const frameNow = await box('.ste-frame'), pxShare = 1 / frameNow.w;
    const k2At = () => lastTracks()[0].clips.find(c => c.id === 'k2');
    let sel = await box('.ste-selbox[data-clip-box=k2]');
    const before2 = structuredClone(k2At().box);
    await drag({ x: sel.cx, y: sel.cy }, { x: sel.cx - 40, y: sel.cy + 30 }, MODS.alt); await saved();
    assert.ok(Math.abs(k2At().box.x - (before2.x - 40 * pxShare)) < .006 && Math.abs(k2At().box.y - (before2.y + 30 / frameNow.h)) < .006, 'Dragged on the preview: ' + JSON.stringify([before2, k2At().box]));
    // Snapping: dropped a few pixels off the frame's centre line, the clip's centre lands on it and the guide shows while dragging.
    sel = await box('.ste-selbox[data-clip-box=k2]');
    const toCentre = frameNow.x + frameNow.w / 2 + 4;
    await mouse('mouseMoved', sel.cx, sel.cy); await mouse('mousePressed', sel.cx, sel.cy);
    for (let i = 1; i <= 8; i++) { await debug.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: sel.cx + (toCentre - sel.cx) * i / 8, y: sel.cy, button: 'left', buttons: 1 }); await pause(16); }
    assert.equal(await js("!!document.querySelector('.ste-snapline.x')"), true, 'A snap guide shows on the centre line');
    await capture('desktop-canvas-snap');
    await mouse('mouseReleased', toCentre, sel.cy); await pause(120); await saved();
    assert.ok(Math.abs(k2At().box.x + k2At().box.w / 2 - .5) < 1e-3, 'Snapped to the centre line: ' + JSON.stringify(k2At().box));
    // Arrow nudges with the box focused: 1 frame pixel, Shift 10.
    const nudged = structuredClone(k2At().box);
    await js("document.querySelector('.ste-selbox[data-clip-box=k2]').focus()");
    await press('ArrowRight'); await press('ArrowDown', 'shift'); await saved();
    assert.ok(Math.abs(k2At().box.x - (nudged.x + 1 / 1920)) < 2e-4 && Math.abs(k2At().box.y - (nudged.y + 10 / 1080)) < 2e-4, 'Nudged 1 px right and 10 px down: ' + JSON.stringify([nudged, k2At().box]));
    // The preview mounts again a moment after an edit; the box keeps the keyboard, so a slow second press still nudges.
    await js("window.__steCanvas = document.querySelector('.ste-frame canvas')");
    await press('ArrowRight'); await wait("document.querySelector('.ste-frame canvas') !== window.__steCanvas"); await pause(100);
    assert.equal(await js("!!document.activeElement?.closest?.('.ste-selbox[data-clip-box=k2]')"), true, 'The clip box keeps the focus when the preview mounts again');
    await press('ArrowLeft'); await saved();
    assert.ok(Math.abs(k2At().box.x - (nudged.x + 1 / 1920)) < 2e-4, 'Nudged there and back: ' + JSON.stringify(k2At().box));
    assert.ok(Math.abs(await playhead() - 5.5) < .02, 'Arrows on the focused clip box do not move the playhead');
    // Scale from a corner, turn with the knob.
    sel = await box('.ste-selbox[data-clip-box=k2] .ste-handle.corner.se');
    const centre = await box('.ste-selbox[data-clip-box=k2]');
    await drag({ x: sel.cx, y: sel.cy }, { x: centre.cx + (sel.cx - centre.cx) * 1.5, y: centre.cy + (sel.cy - centre.cy) * 1.5 }); await saved();
    assert.ok(Math.abs(k2At().scale - 1.5) < .08, 'Scaled from the corner: ' + k2At().scale);
    sel = await box('.ste-selbox[data-clip-box=k2] .ste-handle.rotate');
    const knob = await box('.ste-selbox[data-clip-box=k2]');
    await drag({ x: sel.cx, y: sel.cy }, { x: knob.cx + (knob.cy - sel.cy), y: knob.cy }, MODS.shift); await saved();
    assert.ok(Math.abs(k2At().rotation - 90) < 1, 'Turned a quarter with Shift: ' + k2At().rotation);
    await capture('desktop-canvas-handles');
    // Keyframes: A at 5.5 s keys every property; a drag at 7 s keys the position there.
    await blur(); await press('a'); await saved();
    assert.deepEqual(Object.keys(k2At().keys).sort(), ['opacity', 'rotation', 'scale', 'x', 'y'], 'A keys every property at the playhead');
    assert.ok(Object.values(k2At().keys).every(list => list.length === 1 && Math.abs(list[0].t - .5) < 1e-3), 'At the clip\'s own time 0.5 s');
    await tap({ x: await tX(7), y: rulerBox.cy }); await blur(); await pause(200);
    sel = await box('.ste-selbox[data-clip-box=k2]');
    await drag({ x: sel.cx, y: sel.cy }, { x: sel.cx - 120, y: sel.cy }, MODS.alt); await saved();
    assert.equal(k2At().keys.x.length, 2, 'Dragging an animated clip at another time adds a keyframe there');
    assert.ok(Math.abs(k2At().keys.x[1].t - 2) < 1e-3 && k2At().keys.x[1].v < k2At().keys.x[0].v, 'The new key holds the new place: ' + JSON.stringify(k2At().keys.x));
    assert.equal(await js("document.querySelectorAll('.ste-klane[data-key-track=t1] .ste-key[data-key-clip=k2]').length"), 2, 'Two keyframe diamonds on the row');
    // The playhead between the keys: the engine draws the clip between its two places (our own interpolation).
    await tap({ x: await tX(6.25), y: rulerBox.cy }); await pause(150);
    const mid = await js("(() => { const b = document.querySelector('.ste-selbox[data-clip-box=k2]'); return parseFloat(b.style.left) / 100; })()");
    assert.ok(mid < k2At().keys.x[0].v && mid > k2At().keys.x[1].v, 'Between the keys the clip is between its places: ' + mid);
    // Drag the second diamond half a second earlier (Shift: no snapping to frames).
    let diamond = await box('.ste-key[data-key-clip=k2][data-key-own="2"]');
    await drag({ x: diamond.cx, y: diamond.cy }, { x: diamond.cx - tpps / 2, y: diamond.cy }, MODS.shift); await saved();
    assert.ok(Math.abs(k2At().keys.x[1].t - 1.5) < .05, 'The keyframe moved half a second earlier: ' + JSON.stringify(k2At().keys.x));
    // Pick it, copy, paste at 7.5 s, then delete the picked pasted keys.
    diamond = await box(`.ste-key[data-key-clip=k2][data-key-own="${k2At().keys.x[1].t}"]`);
    await tap({ x: diamond.cx, y: diamond.cy });
    assert.equal(await js("document.querySelectorAll('.ste-key.picked').length"), 1, 'A click picks the keyframe');
    await blur(); await press('c', 'ctrl');
    await tap({ x: await tX(7.5), y: rulerBox.cy }); await blur(); await press('v', 'ctrl'); await saved();
    assert.equal(k2At().keys.x.length, 3, 'Pasted at the playhead');
    assert.ok(Math.abs(k2At().keys.x[2].t - 2.5) < .02, 'At the clip\'s own time 2.5 s: ' + JSON.stringify(k2At().keys.x));
    await blur(); await press('Delete'); await saved();
    assert.equal(k2At().keys.x.length, 2, 'Delete removes the picked keyframes, not the clip');
    assert.ok(lastTracks()[0].clips.some(c => c.id === 'k2'), 'The clip stays');
    // [ and ] jump between keyframes; the Motion inspector shows the eases and sets one.
    await blur(); await press('[');
    assert.ok(Math.abs(await playhead() - 6.5) < .03, '[ goes to the previous keyframe: ' + await playhead());
    await press('[');
    assert.ok(Math.abs(await playhead() - 5.5) < .03, 'and the one before: ' + await playhead());
    await wait("!!document.querySelector('[aria-label=\"Ease from this keyframe\"]') && !document.querySelector('[aria-label=\"Ease from this keyframe\"]').disabled");
    await js("(() => { const s = document.querySelector('[aria-label=\"Ease from this keyframe\"]'); s.value = 'out'; s.dispatchEvent(new Event('change', { bubbles: true })); })()"); await saved();
    assert.ok(Object.values(k2At().keys).every(list => list[0].ease === 'out'), 'The ease is set on every key at that moment');
    await js("document.querySelector('[data-group=clip-motion]').scrollIntoView({ block: 'center' })"); await capture('desktop-keyframes');
    // Step 7: a video clip from the person's own file, with its sound on an audio track at the same time.
    await tab('assets');
    await tap({ x: await tX(.25), y: rulerBox.cy });
    await js("document.querySelector('[aria-label=\"Add Waves at the playhead\"]').click()"); await saved();
    const vclip = lastTracks().flatMap(t => t.clips).find(c => c.kind === 'video');
    assert.ok(vclip && vclip.video === 'media/' + videoSha && Math.abs(vclip.out - 4) < 1e-6 && vclip.fit === 'cover', 'A video clip at the playhead: ' + JSON.stringify(vclip));
    assert.ok(lastTracks().filter(t => t.kind === 'audio').flatMap(t => t.clips).some(c => c.audio === soundAsset && Math.abs(c.start - vclip.start) < 1e-6 && Math.abs(c.out - c.in - 4) < 1e-6), 'Its sound at the same time');
    await tap({ x: await tX(1), y: rulerBox.cy }); await pause(400);
    const lit = await js(`(() => { const c = document.querySelector('.studio-stage canvas'), g = c.getContext('2d'); const b = ${JSON.stringify(vclip.box)};
      const d = g.getImageData(Math.round((b.x + b.w * .3) * c.width), Math.round((b.y + b.h * .3) * c.height), Math.round(b.w * .4 * c.width), Math.round(b.h * .4 * c.height)).data, seen = new Set();
      for (let i = 0; i < d.length; i += 4 * 31) seen.add((d[i] >> 3) + ',' + (d[i + 1] >> 3) + ',' + (d[i + 2] >> 3)); return seen.size; })()`);
    assert.ok(lit > 6, 'The video frame draws in the clip box (' + lit + ' colours)');
    await capture('desktop-video-clip');
    // Step 6: the frame rate on the project.
    await tab('project');
    await js("(() => { const s = document.querySelector('[aria-label=\"Frame rate\"]'); s.value = '60'; s.dispatchEvent(new Event('change', { bubbles: true })); })()"); await saved();
    assert.equal(writes.filter(w => w.path === `/api/videos/${trackId}` && w.method === 'PUT').at(-1).body.fps, 60, 'The frame rate is saved');
    await tab('beat');
    await noOverflow(); await labels();
    win.setContentSize(390, 1000); await pause(400); await noOverflow(); await labels(); await capture('phone-tracks');
    fs.writeFileSync(path.join(output, 'phone-tracks-canvas.png'), Buffer.from((await js("document.querySelector('.studio-stage canvas').toDataURL('image/png')")).split(',')[1], 'base64'));
    assert.equal(await js("[...document.querySelectorAll('.ste-track-tool')].every(n => getComputedStyle(n).display === 'none')"), true, 'Track tools stay on desktop (the phone strip shows beats only)');
    assert.equal(await js("[...document.querySelectorAll('.ste-klane, .ste-khead')].every(n => getComputedStyle(n).display === 'none')"), true, 'Keyframe rows stay on desktop too');
    win.setContentSize(1440, 1000); await pause(300);
    assert.deepEqual(await js('window.__csp || []'), [], 'Nothing refused by the page policy');
    // Studio 2.4 Compare cuts: a change waiting for a yes, beside the saved cut; keeping the old cut discards it.
    await edit('Describe a change', 'Add many more points');
    await js("document.querySelector('[title=\"Ask Kairos to change the video\"]').click()");
    await wait("!!document.querySelector('.ste-pending .ste-run[data-status=pending]')");
    await js("document.querySelector('.ste-pending [aria-label^=\"Compare cuts\"]').click()");
    await wait("document.querySelectorAll('.stu-cut').length===2 && !!document.querySelector('.stu-cut img')");
    assert.ok(await js("/^\\/tab\\/studio\\/compare-[a-f0-9]{12}-r\\d+$/.test(location.pathname)"), 'Compare cuts has its own address');
    assert.deepEqual(await js("[...document.querySelectorAll('.stu-cut-head strong')].map(n => n.textContent)"), ['Old cut', 'New cut']);
    assert.equal(await js("document.querySelectorAll('.stu-strip')[0].querySelectorAll('button').length"), 3, 'Every changed moment in the strip');
    assert.ok(await js("[...document.querySelectorAll('.stu-table li')].some(li => li.textContent.includes('0.5 s longer'))"), 'The whole film says how its length changes');
    await js("document.querySelectorAll('.stu-strip')[0].querySelectorAll('button')[1].click()");
    assert.equal(await js("document.querySelectorAll('.stu-strip')[0].querySelectorAll('button')[1].getAttribute('aria-pressed')"), 'true', 'A moment is chosen');
    assert.equal(await js("document.querySelector('.stu-cut[aria-label=\"Old cut\"] .stu-media-kind').textContent"), 'Not in the old cut', 'A new clip has nothing in the old cut');
    assert.equal(await js("[...document.querySelectorAll('.studio-page-host .stu-side-foot button')].find(b => b.textContent.includes('Use the new cut')).disabled"), false);
    await capture('desktop-compare-cuts'); await noOverflow(); await labels();
    win.setContentSize(390, 1000); await pause(400); await noOverflow(); await labels(); await capture('phone-compare-cuts');
    win.setContentSize(1440, 1000); await pause(300);
    await js("[...document.querySelectorAll('.studio-page-host .stu-side-foot button')].find(b => b.textContent.includes('Keep the old cut')).click()");
    await wait("!!document.querySelector('.studio-stage canvas') && !!document.querySelector('.ste-clip')");
    assert.equal(review.runs[0].status, 'discarded', 'Keeping the old cut discards the proposal');

    // Studio 2.4 Create with drafts and the Shot plan: the brief autosaves as a draft, sending starts the project and plans
    // it, a kept shot stays when planning again, and only "Use this plan" changes the project.
    Object.assign(features, { studio_drafts: true, studio_storyboard: true });
    // Its connections could not be read: it says so and offers Try again, never the guide.
    failModels = true;
    await win.loadURL(base + '/?drafts=0a#/studio');
    await wait("document.querySelector('.stu-home-main #stu-model-btn .mep-btn-name')?.textContent === 'Models could not be read'");
    await js("document.querySelector('#stu-model-btn').click()");
    await wait("document.querySelector('.mep-pop:not([hidden]) .mep-note')?.textContent === 'The models could not be read.'");
    assert.equal(await js("!!document.querySelector('.model-setup-panel')"), false, 'a failed read does not open the setup guide');
    for (const [w, h, size] of [[1440, 1000, 'desktop'], [390, 844, 'phone']]) {
      win.setContentSize(w, h); await pause(400);
      if (!await js("!!document.querySelector('.mep-pop:not([hidden])')")) { await js("document.querySelector('#stu-model-btn').click()"); await wait("!!document.querySelector('.mep-pop:not([hidden]) .mep-note')"); }
      await noOverflow();
      for (const [look, mode] of [['parchment', 'default'], ['night', 'night']]) {
        await js(`import('/static/js/appearance.js').then(m => { m.updateAppearance({ mode: '${mode}' }); return true; })`); await pause(350); await capture(`${size}-create-models-unread-${look}`);
      }
    }
    win.setContentSize(1440, 1000); await pause(300);
    failModels = false;
    if (!await js("!!document.querySelector('.mep-pop:not([hidden])')")) await js("document.querySelector('#stu-model-btn').click()");
    await wait("[...document.querySelectorAll('.mep-pop:not([hidden]) .mep-action')].some(b => b.textContent === 'Try again')");
    await js("[...document.querySelectorAll('.mep-pop:not([hidden]) .mep-action')].find(b => b.textContent === 'Try again').click()");
    await wait("document.querySelector('#stu-model-btn .mep-btn-name')?.textContent !== 'Models could not be read'");
    noModels = true;
    await win.loadURL(base + '/?drafts=0#/studio');
    await wait("!!document.querySelector('.stu-home-main #stu-model-btn')");
    await js("document.querySelector('#stu-model-btn').click()");
    await wait("!!document.querySelector('.model-setup-panel [data-model-setup]')");
    await capture('desktop-create-no-model');
    noModels = false;
    await win.loadURL(base + '/?drafts=1#/studio');
    await wait("!!document.querySelector('.stu-home-main .stu-idea') && document.querySelectorAll('.stu-under-knobs .stu-knob').length >= 3");
    // 2.4.0 prompt bar (Fable's design): the bar holds the idea, Dictate and Send; under it, Reference, Style and Format on the
    // left and the model button on the right.
    assert.deepEqual(await js("[...document.querySelectorAll('.stu-under-knobs .stu-chips .stu-knob')].map(b => b.querySelector('.stu-knob-word').textContent)"),
      ['Reference', 'Style', '16:9 · 28 s'], 'Reference, Style and Format (its value) on the left, under the bar');
    assert.equal(await js("document.querySelector('.stu-under-knobs .stu-knob:nth-child(3)').title"), '16:9 · 28 s', 'The length is in the format knob\'s tooltip');
    await checkRingButtons({ js, waitFor: wait, where: 'Studio', ring: '.stu-under-end .usage-ring' });
    // Format (approved 2026-12-15): three shapes and five lengths in a 248 px popup that stays open while choosing.
    await js("document.querySelector('.stu-under-knobs .stu-knob:nth-child(3)').click()");
    assert.deepEqual(await js("[...document.querySelectorAll('.stu-format-shape')].map(b => b.textContent + ':' + b.getAttribute('aria-pressed'))"), ['16:9:true', '9:16:false', '1:1:false']);
    assert.deepEqual(await js("[...document.querySelectorAll('.stu-format-length')].map(b => b.textContent)"), ['15 s', '28 s', '45 s', '60 s', '90 s']);
    assert.equal(await js("Math.round(document.querySelector('.stu-format-pop').getBoundingClientRect().width)"), 248, 'Format is 248 px');
    assert.equal(await js("(() => { const p = document.querySelector('.stu-format-pop').getBoundingClientRect(), c = document.querySelector('.stu-under-knobs .stu-knob:nth-child(3)').getBoundingClientRect(); return Math.abs(p.left - c.left) < 1 && p.top >= c.bottom; })()"), true, 'Under its chip, left edges aligned');
    assert.equal(await js("(() => { const o = [...document.querySelectorAll('.stu-format-outline')].map(n => n.getBoundingClientRect()); return o[0].width > o[0].height && o[1].height > o[1].width && Math.abs(o[2].width - o[2].height) < 1; })()"), true, 'Each shape is drawn as its outline');
    await js("document.querySelectorAll('.stu-format-shape')[1].click()"); await js("document.querySelectorAll('.stu-format-length')[3].click()");
    assert.equal(await js("!!document.querySelector('.stu-format-pop') && document.querySelectorAll('.stu-format-length')[3].getAttribute('aria-pressed')"), 'true', 'The popup stays open while choosing');
    assert.equal(await js("document.querySelector('.stu-under-knobs .stu-knob:nth-child(3) .stu-knob-word').textContent"), '9:16 · 60 s', 'The knob shows the choice');
    await js("document.querySelector('.stu-under-knobs .stu-knob:nth-child(3)').click()");
    assert.equal(await js("!document.querySelector('.stu-format-pop')"), true, 'A second click on the chip closes it');
    await js("document.querySelector('.stu-under-knobs .stu-knob:nth-child(3)').click()");
    await js("document.querySelectorAll('.stu-format-shape')[0].click()"); await js("document.querySelectorAll('.stu-format-length')[1].click()");
    await js("document.querySelector('.stu-format-pop').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    assert.equal(await js("!document.querySelector('.stu-format-pop') && document.querySelector('.stu-under-knobs .stu-knob:nth-child(3) .stu-knob-word').textContent"), '16:9 · 28 s', 'Esc closes it');
    // The mockup's bar: + on the left, Dictate and Send on the right, 32 px with the 12 px corner; Send is gold only with an idea.
    const bar = await js("(() => { const c = document.querySelector('.stu-composer'), p = c.querySelector('.stu-plus'), s = c.querySelector('.stu-send'), r = c.getBoundingClientRect();"
      + " return { plusFirst: c.querySelector('.stu-composer-row').firstElementChild === p, h: Math.round(r.height), send: [s.getBoundingClientRect().width, getComputedStyle(s).borderTopLeftRadius, s.classList.contains('on')], chips: c.querySelectorAll('.stu-ref-chip').length,"
      + " parts: [...c.children, ...c.querySelectorAll('.stu-composer-row *')].filter(n => n.getClientRects().length).map(n => n.className + ':' + Math.round(n.getBoundingClientRect().height)) }; })()");
    assert.ok(bar.plusFirst && bar.h <= 110 && bar.send[0] === 32 && bar.send[1] === '12px' && !bar.send[2] && bar.chips === 0, 'The bar is the mockup\'s size and shape ' + JSON.stringify(bar));
    assert.equal(await js("document.querySelector('.stu-composer .stu-chips-end').lastElementChild.classList.contains('stu-send')"), true, 'Send ends the bar');
    assert.equal(await js("!!document.querySelector('.stu-under-end #stu-model-btn')"), true, 'The model button sits on the right under the bar');
    assert.equal(await js("document.querySelector('#stu-model-btn .mep-btn-eff').hidden"), true, 'No effort before a model is chosen');
    // Model, then its thinking effort: the levels the model publishes, saved on the draft's binding.
    await js("document.querySelector('#stu-model-btn').click()");
    // With no model yet the button opens the model list straight away (David 2026-12-16), not an effort card with no levels.
    await wait("document.querySelector('.mep-pop:not([hidden])')?.dataset.face === 'models' && document.querySelectorAll('.mep-opt:not(.mep-action)').length === 1 && !!document.querySelector('.mep-more')");
    assert.equal(await js("document.querySelector('.mep-grp').textContent"), 'Test model', 'The card lists the connections that can plan and edit');
    await js("document.querySelector('.mep-opt').click()");
    await wait("!!document.querySelector('.mep-pop:not([hidden]) .mep-slider')");
    assert.equal(await js("document.querySelector('.mep-slider').getAttribute('aria-valuemax')"), '2', 'The model\'s own levels: Low, Medium, High');
    assert.equal(await js("document.querySelector('.mep-lvl').textContent"), 'Medium', 'It starts at the model\'s default');
    assert.equal(await js("document.querySelector('#stu-model-btn .mep-btn-name').textContent"), 'Test Model 1');
    const studioPop = await js("(() => { const p = document.querySelector('.mep-pop').getBoundingClientRect(), k = document.querySelector('#stu-model-btn').getBoundingClientRect(); return { down: p.top >= k.bottom, right: Math.abs(p.right - k.right) <= 1 }; })()");
    assert.ok(studioPop.down && studioPop.right, 'On Studio\'s home the popup opens downward from the button ' + JSON.stringify(studioPop));
    await capture('desktop-create-effort');
    await js("{ const s = document.querySelector('.mep-slider'); s.focus(); s.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); }");
    await wait("document.querySelector('#stu-model-btn .mep-btn-eff').textContent === 'High'");
    await js("document.querySelector('#stu-model-btn').click()");
    // References: a pasted link and a file (through +), counted on the knob and listed in its popover; up to three.
    const refChips = "(() => { document.querySelector('.stu-knob:first-child').click(); const n = document.querySelectorAll('.stu-popover .stu-ref-chip').length; document.querySelector('.stu-popover')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return n; })()";
    await js("document.querySelector('.stu-knob:first-child').click()");
    await wait("!!document.querySelector('.stu-popover [aria-label=\"Paste a link\"]')");
    await js("(() => { const f = document.querySelector('.stu-popover [aria-label=\"Paste a link\"]'); f.value = 'https://example.com/spring-look'; f.dispatchEvent(new Event('input', { bubbles: true })); })()");
    await js("[...document.querySelectorAll('.stu-popover .stu-btn')].find(b => b.textContent === 'Add').click()");
    await wait("document.querySelector('.stu-knob:first-child .stu-knob-word').textContent === '1 reference' && !document.querySelector('.stu-popover')");
    assert.equal(await js(refChips), 1, 'The link is listed in the popover');
    assert.equal(await js("document.querySelectorAll('.stu-composer .stu-ref-chip').length"), 0, 'References never stretch the bar');
    await js("(async () => { const input = document.querySelector('.stu-composer input[type=file]'); const dt = new DataTransfer(); dt.items.add(new File(['clip'], 'sample-clip.mp4', { type: 'video/mp4' })); input.files = dt.files; input.dispatchEvent(new Event('change')); })()");
    await wait("document.querySelector('.stu-knob:first-child .stu-knob-word').textContent === '2 references'");
    assert.equal(await js(refChips), 2, 'The knob counts them and the popover lists them');
    await js("document.querySelector('.stu-knob:first-child').click()");
    await js("(() => { const f = document.querySelector('.stu-popover [aria-label=\"Paste a link\"]'); f.value = 'https://example.com/third'; f.dispatchEvent(new Event('input', { bubbles: true })); })()");
    await js("[...document.querySelectorAll('.stu-popover .stu-btn')].find(b => b.textContent === 'Add').click()");
    await wait("document.querySelector('.stu-knob:first-child .stu-knob-word').textContent === '3 references'");
    assert.equal(await js("document.querySelector('.stu-plus').disabled"), true, 'Three is the most: + is off');
    await js("document.querySelector('.stu-knob:first-child').click()");
    assert.equal(await js("document.querySelector('.stu-popover [aria-label=\"Paste a link\"]').disabled && document.querySelector('.stu-popover .stu-pop-row').disabled"), true, 'Three is the most');
    await js("document.querySelectorAll('.stu-popover .stu-ref-x')[2].click()");
    await wait("document.querySelectorAll('.stu-popover .stu-ref-chip').length === 2 && document.querySelector('.stu-knob:first-child .stu-knob-word').textContent === '2 references'");
    await js("document.querySelector('.stu-popover').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    // Style: saved, built in, and a new style made here, without leaving the page.
    // Style (approved 2026-12-15): Yours and Built in as tiles (a two-colour swatch, the name under it), then + New style.
    await js("document.querySelectorAll('.stu-knob')[1].click()");
    assert.deepEqual(await js("[...document.querySelectorAll('.stu-style-pop .stu-pop-label')].map(n => n.textContent)"), ['Yours', 'Built in']);
    assert.deepEqual(await js("[...document.querySelectorAll('.stu-style-tile')].map(b => b.textContent)"), ['Saturday league', 'Flat 2D']);
    assert.equal(await js("Math.round(document.querySelector('.stu-style-pop').getBoundingClientRect().width)"), 320, 'Style is 320 px');
    assert.equal(await js("(() => { const s = document.querySelector('.stu-style-swatch').getBoundingClientRect(); return Math.round(s.width) + 'x' + Math.round(s.height); })()"), '44x44', 'A 44 px swatch');
    assert.equal(await js("(() => { const b = getComputedStyle(document.querySelector('.stu-style-tile[data-style=flat-2d] .stu-style-swatch')).backgroundImage; return b.includes('rgb(159, 214, 198)') && b.includes('rgb(47, 106, 99)'); })()"), true, 'The swatch shows the style\'s two colours');
    await js("document.querySelector('.stu-style-tile[data-style=flat-2d]').click()");
    assert.equal(await js("!document.querySelector('.stu-style-pop') && document.querySelectorAll('.stu-knob')[1].textContent"), 'Flat 2D', 'Picking closes the popup and names the style');
    await js("document.querySelectorAll('.stu-knob')[1].click()");
    assert.equal(await js("document.querySelector('.stu-style-tile[data-style=flat-2d]').getAttribute('aria-pressed')"), 'true', 'The chosen style is marked');
    await js("document.querySelector('.stu-style-tile[data-style=flat-2d]').click()");
    assert.equal(await js("document.querySelectorAll('.stu-knob')[1].textContent"), 'Style', 'Picking it again lets Kairos choose');
    await js("document.querySelectorAll('.stu-knob')[1].click()");
    await js("document.querySelector('.stu-style-new').click()");
    await wait("!!document.querySelector('dialog.stu-sheet[open]')");
    await capture('desktop-create-new-style');
    assert.deepEqual(await js("[...document.querySelectorAll('dialog.stu-sheet .stu-pop-label, dialog.stu-sheet .stu-pop-note, dialog.stu-sheet .stu-btn')].map(n => n.textContent)"),
      ['Name', 'Look', 'Needs approval in Content', 'Cancel', 'Save'], 'The New style sheet as drawn');
    await edit('Name', 'Warm launch'); await edit('Describe the look', 'Soft daylight, warm grain and slow push-ins');
    await js("[...document.querySelectorAll('dialog.stu-sheet .stu-btn')].find(b => b.textContent === 'Save').click()");
    await wait("!document.querySelector('dialog.stu-sheet') && document.querySelectorAll('.stu-knob')[1].textContent.includes('Warm launch')");
    assert.equal(await js("location.pathname"), '/tab/studio', 'Making a style stays on the home');
    assert.equal(writes.filter(w => w.path === '/api/style-packs' && w.method === 'POST').at(-1).body.source, 'brief', 'A new style is made from its brief');
    await edit('Describe the video', 'A spring season trailer for the Saturday league');
    await wait("document.querySelector('.stu-status')?.textContent.startsWith('Draft saved')");
    const savedDraft = writes.filter(w => /\/api\/tab-studio\/drafts\/[^/]+$/.test(w.path) && w.method === 'PUT').at(-1);
    assert.equal(savedDraft.body.idea, 'A spring season trailer for the Saturday league', 'The brief autosaves');
    const savedId = savedDraft.path.split('/').pop();
    assert.equal(savedDraft.body.expected_revision, drafts[savedId].revision - 1, 'Each autosave is by revision');
    assert.deepEqual(savedDraft.body.binding, { endpoint_id: 'c1', model: 'test-model-1', effort: 'high' }, 'The model (within its connection) and its thinking effort are on the draft');
    assert.deepEqual(savedDraft.body.references, [{ kind: 'link', url: 'https://example.com/spring-look' }, { kind: 'file', id: 'a1b2c3d4e5f6', filename: 'sample-clip.mp4' }], 'The references are on the draft');
    assert.deepEqual(savedDraft.body.style, { kind: 'saved', pack_id: 'pk9', version: 1 }, 'The new style is used');
    assert.ok(writes.some(w => w.path === '/api/chat/attachments'), 'The reference file was uploaded');
    await noOverflow(); await labels(); await capture('desktop-create-draft');
    win.setContentSize(390, 1000); await pause(400); await noOverflow(); await labels();
    assert.equal(await js("[...document.querySelectorAll('.stu-under-knobs .stu-knob, #stu-model-btn, .stu-send, .stu-plus, .stu-mic')].filter(b => b.getClientRects().length).every(b => b.getBoundingClientRect().height >= 44)"), true, 'Phone knobs are 44 px targets');
    assert.deepEqual(await js("[...document.querySelectorAll('.stu-under-knobs .stu-knob-word')].filter(n => n.getClientRects().length).map(n => n.getBoundingClientRect().height <= 26)"), [true, true, true], 'A chip keeps its words on one line');
    // Popups stay inside the page area, also from a chip row that scrolls sideways.
    await js("document.querySelectorAll('.stu-knob')[1].click()");
    assert.equal(await js("(() => { const r = document.querySelector('.stu-style-pop').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.width > 200 && document.elementFromPoint(r.left + r.width / 2, r.top + 12)?.closest('.stu-style-pop') !== null; })()"), true, 'On a phone the Style popup stays on screen, unclipped');
    await js("document.querySelector('.stu-style-pop').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    assert.equal(await js("(() => { const t = document.querySelector('textarea.stu-idea'); const c = getComputedStyle(t); return c.borderTopWidth === '0px' && c.resize === 'none'; })()"), true, 'The prompt has no box of its own');
    assert.ok(await js("(() => { const p = document.querySelector('.stu-plus').getBoundingClientRect(), s = document.querySelector('.stu-send').getBoundingClientRect(); return Math.abs((p.top + p.bottom) / 2 - (s.top + s.bottom) / 2) <= 1; })()"), 'On a phone + and Send share one row');
    await capture('phone-create'); win.setContentSize(1440, 1000); await pause(300);
    await js("document.querySelector('.stu-send').click()");
    await wait("location.pathname.startsWith('/tab/studio/plan-') && document.querySelectorAll('.stu-shot').length===3");
    assert.ok(writes.some(w => w.path.endsWith('/start') && w.method === 'POST'), 'Sending starts the project');
    assert.ok(await js("document.querySelector('.studio-page-host .stu-meta').textContent.startsWith('3 shots')"), 'The plan says how many shots');
    assert.ok(await js("document.querySelector('.stu-callout').textContent.includes('12 s of the 28 s target')"), 'What the plan could not do is shown');
    assert.equal(await js("[...document.querySelectorAll('.stu-keep')].every(b => b.getBoundingClientRect().height >= 44)"), true, 'Keep is a 44 px target');
    await js("document.querySelector('.stu-shot[data-shot=p2] .stu-keep').click()");
    assert.equal(await js("document.querySelector('.stu-shot[data-shot=p2] .stu-keep').getAttribute('aria-pressed')"), 'true', 'Keep holds the shot');
    await capture('desktop-shot-plan'); await noOverflow(); await labels();
    win.setContentSize(390, 1000); await pause(400); await noOverflow(); await labels(); await capture('phone-shot-plan');
    win.setContentSize(1440, 1000); await pause(300);
    await js("[...document.querySelectorAll('.studio-page-host .stu-side-foot button')].find(b => b.textContent.includes('Plan again')).click()");
    await wait("document.querySelectorAll('.stu-shot').length===3 && document.querySelector('.stu-shot[data-shot=p2]')?.dataset.kept==='true' && document.querySelector('.stu-shot[data-shot=p1]')?.dataset.kept==='false'");
    const again = writes.filter(w => w.path.endsWith('/plan') && w.method === 'POST');
    assert.equal(again.length, 2, 'Planned twice');
    assert.deepEqual([again[1].body.keep, again[1].body.keep_from], [['p2'], again[0].body.request_id], 'Planning again names the kept shot and the plan it came from');
    const planBase = project.version;
    await js("[...document.querySelectorAll('.studio-page-host .stu-side-foot button')].find(b => b.textContent.includes('Use this plan')).click()");
    await wait("!!document.querySelector('.studio-stage canvas') && !!document.querySelector('.ste-clip')");
    assert.equal(project.version, planBase + 1, 'Only Use this plan changes the project');

    // Free (approved 2026-12-25, host feature studio_free_direction): one tile alone above Yours, the choice for a film with no style.
    Object.assign(features, { studio_free_direction: true });
    const pack = (id, name, a, b, more) => ({ id, name, swatch: [a, b], ...more }), mine = { approved_version: 1, versions: [{ version: 1, status: 'approved' }] };
    stylesShown = { packs: [pack('pk1', 'Harbour calm', '#dfe7ea', '#2d4a5c', mine), pack('pk2', 'Warm launch', '#ffd9b8', '#7f5a7a', mine)],
      built_in: [pack('crayon-explainers', 'Crayon Explainers', '#efe6d2', '#5a5248'),
        pack('illustrated-stories', 'Illustrated Stories', '#f2c7a5', '#6a4a6e'),
        pack('motion-type', 'Motion type', '#f4f1ea', '#1f1d1a'),
        pack('flat-2d', 'Flat 2D explainer', '#9fd6c6', '#2f6a63'),
        pack('glossy-3d', 'Glossy 3D mascot', '#b9d2e3', '#3d5a80'),
        pack('voxel-3d', 'Blocky voxel 3D', '#b5c7a5', '#5b7a3a'),
        pack('cinematic-film', 'Cinematic film', '#d9b260', '#2a2347'),
        pack('block-classic', 'Classic block', '#d99a92', '#7d3c35'),
        pack('world-25d', '2.5D World', '#cdbfd9', '#4b3f6b')] };
    const styleKnob = "document.querySelectorAll('.stu-under-knobs .stu-knob')[1]", freeTile = "document.querySelector('.stu-style-tile[data-style=free]')";
    const openStyle = async () => { await js(`${styleKnob}.click()`); await wait("!!document.querySelector('.stu-style-pop')"); };
    const keptStyle = async kind => { for (let i = 0; i < 60; i++) { if (Object.values(drafts).at(-1)?.style?.kind === kind) return; await pause(100); } assert.fail('the draft does not hold ' + kind); };
    const crop = async name => {                 // the button and its menu, at the drawing's size (free-tile.png)
      const b = await js(`(() => { const p = document.querySelector('.stu-style-pop').getBoundingClientRect(), k = ${styleKnob}.getBoundingClientRect(); const y = Math.min(p.top, k.top) - 12, x = Math.min(p.left, k.left) - 12; return { x, y, width: Math.max(p.right, k.right) + 12 - x, height: Math.max(p.bottom, k.bottom) + 12 - y }; })()`);
      const shot = await debug.sendCommand('Page.captureScreenshot', { format: 'png', clip: { ...b, scale: 1.5 } });
      fs.writeFileSync(path.join(output, name + '.png'), Buffer.from(shot.data, 'base64'));
    };
    const look = async mode => { await js(`import('/static/js/appearance.js').then(m => { m.updateAppearance({ mode: '${mode}' }); return true; })`); await pause(350); };
    const draftsBefore = { ...drafts }; for (const key of Object.keys(drafts)) delete drafts[key];
    await js("Object.keys(localStorage).filter(k => /studio.*draft|draft.*studio/i.test(k)).forEach(k => localStorage.removeItem(k))");
    await win.loadURL(base + '/?drafts=free#/studio');
    await wait("!!document.querySelector('.stu-home-main .stu-idea') && document.querySelectorAll('.stu-under-knobs .stu-knob').length >= 3");
    await devtools();
    for (const [name, mode] of [['parchment', 'default'], ['night', 'night']]) { await look(mode); await openStyle(); await crop('free-tile-offered-' + name); await js(`${styleKnob}.click()`); }
    await openStyle();
    assert.deepEqual(await js("[...document.querySelector('.stu-style-pop').children].slice(0, 5).map(n => n.className.split(' ')[0] + ':' + n.children.length)"), ['stu-style-grid:1', 'stu-pop-label:0', 'stu-style-grid:2', 'stu-pop-label:0', 'stu-style-grid:9'], 'Free is a row of its own above Yours and Built in');
    assert.deepEqual(await js(`(() => { const t = ${freeTile}, s = t.querySelector('.stu-style-swatch').getBoundingClientRect(), other = document.querySelector('.stu-style-tile[data-style=pk1] .stu-style-swatch').getBoundingClientRect(); return [t.textContent, t.tagName, t.getAttribute('aria-pressed'), t.getAttribute('aria-label').startsWith('Free'), s.width, s.height, s.left === other.left, (i => Math.abs(i.left + i.width / 2 - s.left - 22) < .6 && Math.abs(i.top + i.height / 2 - s.top - 22) < .6)(t.querySelector('svg').getBoundingClientRect())]; })()`),
      ['Free', 'BUTTON', 'false', true, 44, 44, true, true], 'The tile: the swatches\' size and column, the star in its middle, a name for a screen reader');
    // By keyboard: focus it, Space picks it, the menu closes and the focus is back on the button.
    await js(`${freeTile}.focus()`); assert.equal(await js(`document.activeElement === ${freeTile}`), true, 'It takes the focus');
    await press(' ');
    assert.deepEqual(await js(`[!document.querySelector('.stu-style-pop'), ${styleKnob}.textContent, ${styleKnob}.getAttribute('aria-label'), document.activeElement === ${styleKnob}]`), [true, 'Free', 'Style: Free. Change', true]);
    await keptStyle('free');
    // Kept: a new load of the window shows it picked.
    await win.loadURL(base + '/?drafts=free2#/studio');
    await wait(`${styleKnob}?.textContent === 'Free'`); await devtools();
    for (const [name, mode] of [['parchment', 'default'], ['night', 'night']]) {
      await look(mode); await openStyle(); await crop('free-tile-picked-' + name);
      assert.deepEqual(await js(`(() => { const t = ${freeTile}, gold = getComputedStyle(${styleKnob}.querySelector('.stu-icon')).color, s = t.querySelector('.stu-style-swatch'); return [t.getAttribute('aria-pressed'), getComputedStyle(s).color === gold, getComputedStyle(s).boxShadow.startsWith(gold)]; })()`), ['true', true, true], 'Picked: the ring and the star are gold, ' + name);
      await js(`${styleKnob}.click()`);
    }
    // Changed for a style, taken back, and picked again: one choice at a time.
    await openStyle(); await js("document.querySelector('.stu-style-tile[data-style=motion-type]').click()"); await keptStyle('builtin');
    assert.equal(await js(`${styleKnob}.textContent`), 'Motion type');
    await openStyle(); assert.equal(await js("document.querySelectorAll('.stu-style-tile[aria-pressed=true]').length"), 1); await js(`${freeTile}.click()`); await keptStyle('free');
    await openStyle(); await js(`${freeTile}.click()`); await keptStyle('auto');
    assert.equal(await js(`${styleKnob}.textContent`), 'Style', 'Pressing it again takes it back');
    win.setContentSize(390, 844); await pause(400); await openStyle();
    assert.equal(await js(`(() => { const r = document.querySelector('.stu-style-pop').getBoundingClientRect(), t = ${freeTile}.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && t.top >= r.top && t.bottom <= r.bottom && t.height >= 44; })()`), true, 'On a phone\'s width it is whole');
    await noOverflow(); await labels(); await crop('free-tile-phone'); win.setContentSize(1440, 1000); await pause(300);
    // Switched off there is no such tile (the server gives a kept "free" back as no choice).
    Object.assign(features, { studio_free_direction: false });
    await win.loadURL(base + '/?drafts=free3#/studio'); await wait(`!!${styleKnob}`); await openStyle();
    assert.equal(await js(`!!${freeTile}`), false);
    await js(`${styleKnob}.click()`);
    stylesShown = null; await look('default');
    for (const key of Object.keys(drafts)) delete drafts[key]; Object.assign(drafts, draftsBefore);
    Object.assign(features, { studio_drafts: false, studio_storyboard: false });

    // A long video: chapter headings and timeline markers, a render stopped by an app restart with Resume, the plan gate, then progress per chapter.
    await win.loadURL(base + '/#/studio/' + longId); await wait("!!document.querySelector('.studio-stage canvas')");
    assert.equal(await js("document.querySelectorAll('.studio-chapter').length"), 3, 'Chapter headings in the beat list');
    assert.deepEqual(await js("[...document.querySelectorAll('.ste-mark')].map(m => m.textContent)"), ['1. Opening', '2. Phases', '3. Tides'], 'Chapter markers on the timeline');
    assert.equal(await js("document.querySelector('[aria-label=\"Chapter that starts at this beat\"]').value"), 'Opening');
    assert.equal(await js("document.querySelectorAll('.ste-wave[data-wave=spans]').length"), 0, 'Unspoken lines show as not narrated yet');
    await tab('render');
    await wait("document.querySelector('.studio-long-job')?.textContent.includes('Stopped when the app closed')");
    assert.ok(await js("document.querySelector('.studio-plan').dataset.planStatus==='none'"));
    assert.ok(await js("document.querySelector('.studio-disk').textContent.includes('saved chapter parts 12.0 MB')"));
    await click('Resume render');
    await pause(400);
    assert.equal(writes.filter(w => w.path === `/api/videos/${longId}/render`).length, 0, 'No long render before the plan is approved');
    await click('Approve plan');
    await wait("document.querySelector('.studio-plan')?.dataset.planStatus==='approved'");
    assert.deepEqual(writes.filter(w => w.path === `/api/videos/${longId}/plan/approve`).at(-1).body, { expected_hash: 'abc123def4567890abc12345' },
      'The approval names the plan as just saved (2.4.0, R3)');
    await click('Resume render');
    await wait("document.querySelector('.studio-long-job[data-long-status^=rendering]')?.textContent.includes('1 of 3 chapters done')");
    assert.ok(await js("document.querySelector('.studio-long-job').textContent.includes('41.5 frames a second')"));
    assert.equal(await js("document.querySelectorAll('.studio-long-job [data-chapter-state=rendering] progress').length"), 1);
    await capture('long-render');
    await wait("document.querySelector('.studio-long-job')?.dataset.longStatus==='ready'");
    await wait("[...document.querySelectorAll('.studio-download a[download]')].some(a=>a.textContent==='Download chapter list')");
    await noOverflow(); await labels();
    // A render with no delivery report (made before the checks) says it cannot be posted yet, and Check this file checks it.
    assert.equal(await js("document.querySelector('.studio-download[data-render-file=\"16-9-v1.mp4\"] .studio-delivery').dataset.delivery"), 'unchecked');
    assert.ok(await js("document.querySelector('.studio-download[data-render-file=\"16-9-v1.mp4\"] .studio-delivery').textContent.includes('Content cannot post it yet')"));
    await tab('delivery');
    assert.equal(await js("document.querySelector('.ste-delivery .studio-publish').dataset.publish"), 'unchecked', 'An unchecked file cannot be posted yet');
    await js("document.querySelector('.ste-delivery [data-check-file]').click()");
    await wait("document.querySelector('.ste-delivery .studio-publish')?.dataset.publish==='ok'");
    assert.equal(await js("document.querySelectorAll('.ste-delivery [data-check-group=notes] li[data-note]').length"), 1, 'The loudness miss is listed as a note');
    await capture('long-delivery-tab');
    await tab('render');
    await wait("document.querySelector('.studio-download[data-render-file=\"16-9-v1.mp4\"] .studio-delivery')?.dataset.delivery==='ok'");
    assert.ok(writes.some(w => w.path === `/api/videos/${longId}/renders/16-9-v1.mp4/check`), 'Check this file asks the backend to check the file');
    assert.equal(await js("document.querySelector('.studio-download[data-render-file=\"16-9-v1.mp4\"] li[data-note] .studio-delivery-mark').textContent"), 'Note', 'A short clip loudness miss is a note');
    await capture('long-checked');
    await tab('beat');
    // Step 6: exports. WebM, MOV and a GIF of the work area, made from the MP4 of this version.
    await win.loadURL(base + '/#/studio/' + id); await wait("!!document.querySelector('.studio-stage canvas')");
    await tab('render');
    await wait("!!document.querySelector('[data-group=exports]')");
    await click('Export WebM');
    // An export takes three job polls, 3 s apart, after the save: give it 30 s, not the usual 15.
    await wait("[...document.querySelectorAll('.studio-job[data-job-kind=export] a[download]')].some(a => a.textContent === 'Download WEBM')", 600);
    assert.equal(writes.filter(w => w.path === `/api/videos/${id}/render`).at(-1).body.format, 'webm', 'The export asks for WebM');
    const ruler0 = await box('.ste-lane.ste-ruler');
    await blur(); await tap({ x: await timeX(1), y: ruler0.cy }); await blur(); await press('i');
    await tap({ x: await timeX(2.5), y: ruler0.cy }); await blur(); await press('o'); await tab('render');
    await js("[...document.querySelectorAll('[data-group=exports] button')].find(b => b.textContent.startsWith('Export GIF')).click()");
    // The export saves first, then asks: wait for the ask itself, not a fixed pause.
    for (let n = 0; n < 200 && writes.filter(w => w.path === `/api/videos/${id}/render`).at(-1).body.format !== 'gif'; n++) await pause(50);
    const gifAsk = writes.filter(w => w.path === `/api/videos/${id}/render`).at(-1).body;
    assert.equal(gifAsk.format, 'gif', 'The GIF export'); assert.ok(Math.abs(gifAsk.start - 1) < .05 && Math.abs(gifAsk.end - 2.5) < .05, 'of the work area: ' + JSON.stringify(gifAsk));
    await js("document.querySelector('[data-group=exports]').scrollIntoView({ block: 'center' })"); await capture('desktop-exports');
    await tab('beat');
    // 2.4.0 audit gaps (Studio editor rows 15, 17, 21, 29 to 31, 36, 41 to 43): the video shell with everything a new Kairos has on.
    // Every part is read-only or goes through the routes mocked above; nothing here asks a model.
    {
      const asBefore = { ...Object.fromEntries(Object.keys(shipped).map(name => [name, false])), ...features };
      Object.assign(features, shipped, { studio_file_cuts: false });   // its own step below turns it on, with an answer for /cuts
      for (const name of ['studio_editor_v2', 'studio_drafts', 'studio_storyboard', 'studio_jobs', 'studio_model_probes', 'studio_binding', 'studio_evidence']) assert.equal(features[name], true, name + ' ships on');
      const nowSec = Date.now() / 1000, mk = (id, state, extra = {}) => ({ id, kind: 'render', project_id: trackId, mode: 'master', aspect: '16:9', state, step: state, last_verified: 'queued', error: null, repeats: 0, created_at: nowSec - 40, updated_at: nowSec, elapsed: 33, eta: null, ...extra });
      fixtureState.studioEditor = { projects: { [trackId]: trackProject }, host: 'Studio PC', hostVersion: undefined, rendering: [{ id: 'job_live' }],
        jobs: [mk('job_live', 'workprint', { eta: { low: 40, high: 70, from: 5 } }), mk('job_bad', 'failed', { error: { message: 'FFmpeg stopped.' } })],
        deliveries: { '16-9-v1.mp4': { ...gapDelivery, status_label: 'Master checked', status_reasons: ['Every check passed on the master.'] } },
        packet: { covered: [{ from: 0, to: 4, sheet: 's1' }], omitted: [{ from: 4, to: 6, why: 'Static hold' }], loops: [], statement: 'Not every frame was inspected.', frames: { inspected_all: false } },
        cameraFindings: { 0: [{ kind: 'jump', severity: 'noticeable', message: 'The camera jumps at this join.' }] }, words: [0.5],
        short: { short: true, need: 3, have: 2.5, message: 'This sound is 0.5 s shorter than its clip.', options: [{ choice: 'replace', label: 'Replace', needs: 'a longer file' }, { choice: 'shorten', label: 'Shorten the clip', result: 'The clip ends with the sound.' },
          { choice: 'silence', label: 'Leave silence', result: 'The rest stays quiet.' }, { choice: 'loop', label: 'Loop the sound', result: 'The sound repeats.' }] } };
      gapRenders.push('16-9-v1.mp4');
      await win.webContents.session.clearCache();
      await js("import('/static/js/api.js').then(m => { m.clearSharedReads(); return true; })");
      win.setContentSize(1440, 900);
      asks.length = 0; writes.length = 0;
      await win.loadURL(base + '/#/studio/' + trackId); await wait("!!document.querySelector('.stv-shell .stv-tabs')");
      const q = selector => js(`!!document.querySelector(${JSON.stringify(selector)})`), text = selector => js(`document.querySelector(${JSON.stringify(selector)})?.textContent || ''`);
      const press2 = selector => js(`document.querySelector(${JSON.stringify(selector)}).click()`);
      const writeTo = (suffix, method = 'POST') => writes.filter(w => w.method === method && w.path.endsWith(suffix));
      // The shared clock (row 31): the cursor says its frame and shot, read from the server's own frame ranges.
      await wait("!!document.querySelector('.stv-cursor-line') && document.querySelector('.stv-cursor-line').textContent.includes('Frame')");
      assert.match(await text('.stv-cursor-line'), /^Frame \d+, shot 1/, 'The cursor reads the server clock');
      // The Render tab, drawn as the board has it (rows 41 to 43).
      await press2('.stv-tab[data-tab=render]'); await wait("!!document.querySelector('.stv-render [data-job=job_live]')");
      assert.equal(await js("[...document.querySelectorAll('.stv-render-modes button')].map(b => b.textContent).join(',')"), 'Workprint,Master', 'Workprint outlined, Master gold');
      assert.match(await text('.stv-host-line'), /Rendering on Studio PC/, 'Row 43: where it renders');
      await wait("[...document.querySelectorAll('[data-delivery-status]')].some(n => n.textContent === 'Master checked')");
      assert.equal(await q('.stv-render-file [data-status]'), true, 'Row 41: the file says its state');
      assert.match(await text('.stv-render-drawer, .stv-jobs'), /33 s/, 'Row 42: the job says how long it has run');
      assert.match(await text('.stv-job[data-job=job_live]'), /On Studio PC/); assert.match(await text('.stv-job[data-job=job_live]'), /40 s to 70 s/, 'Row 42: an ETA range, never one number');
      await wait("document.querySelector('[data-camera]')?.textContent.includes('1 of 2')"); assert.match(await text('[data-packet]'), /4 s shown to the reviewer, 2 s left out\. Not every frame was inspected\./, 'The reviewer packet says what it left out');
      await capture('gaps-render-1440');
      await press2('.stv-job[data-job=job_live] [data-act=cancel-job]');
      for (let n = 0; n < 100 && !writeTo('/api/studio/jobs/job_live/cancel').length; n++) await pause(50);
      assert.equal(writeTo('/api/studio/jobs/job_live/cancel').length, 1, 'Row 42: Cancel asks the job route');
      await wait("document.querySelector('.stv-job[data-job=job_live]')?.dataset.state === 'cancelled'");
      await press2('.stv-job[data-job=job_bad] [data-act=retry-job]');
      for (let n = 0; n < 100 && !writeTo('/api/studio/jobs/job_bad/retry').length; n++) await pause(50);
      assert.equal(writeTo('/api/studio/jobs/job_bad/retry').length, 1, 'Retry asks the job route'); await wait("/No model was asked|used your model/.test(document.querySelector('.stv-job[data-job=job_bad] [role=status]')?.textContent || '')");
      // Behind (row 43): the host has a newer cut than this copy has seen.
      fixtureState.studioEditor.hostVersion = trackProject.version + 4;
      await press2('.stv-tab[data-tab=shot]'); await press2('.stv-tab[data-tab=render]');
      await wait("!!document.querySelector('[data-act=reload-behind]')"); assert.match(await text('.stv-host-line'), /behind/i, 'A copy that is behind says so');
      fixtureState.studioEditor.hostVersion = undefined;
      // The Shot inspector: test frames, drawn without saving (rows 21 and 30).
      await press2('.stv-tab[data-tab=shot]'); await wait("!!document.querySelector('[data-act=test-frames]')");
      await press2('[data-act=test-frames]'); await wait("document.querySelectorAll('.stv-testframe').length === 3");
      assert.match(await text('.stv-testframes'), /Drawn without saving/, 'Test frames are honest that nothing was saved');
      await capture('gaps-shot-1440');
      // The Ask: scope and its own run id (rows 29 and 15), Cancel while it runs, then the model note (row 17).
      await press2('.stv-scope'); await wait("!!document.querySelector('[role=menu] [role=menuitem], [role=menu] button')");
      const scopeItems = await js("[...document.querySelectorAll('[role=menu] [role=menuitem], [role=menu] button')].map(b => b.textContent.trim()).filter(Boolean).slice(0, 3)");
      assert.deepEqual([scopeItems[0], scopeItems[1].slice(0, 14), scopeItems[2]], ['This shot', 'Selected range', 'Whole film'], 'The scope menu');
      assert.match(scopeItems[1], /Set In and Out/, 'A range with no work area says what to do first');
      await js("[...document.querySelectorAll('[role=menu] [role=menuitem], [role=menu] button')].find(b => b.textContent.trim() === 'This shot').click()");
      await js("(() => { const b = document.querySelector('.stv-prompt-input'); b.value = 'Make this slow and gentle'; b.dispatchEvent(new Event('input', { bubbles: true })); })()");
      await press2('.stv-send');
      for (let n = 0; n < 200 && !asks.length; n++) await pause(50);
      assert.equal(asks.length, 1, 'The Ask reached the server'); assert.equal(asks[0].scope, 'shot', 'The Ask sends its scope');
      assert.match(asks[0].run_id, /^r[0-9a-f]{10}$/, 'and its own run id');
      await wait("!!document.querySelector('[data-act=cancel-ask]') && !document.querySelector('[data-act=cancel-ask]').closest('[hidden]')"); await capture('gaps-ask-running-1440');
      const letGo = {}; cancelGate = { run: new Promise(r => { letGo.run = r; }), cancel: new Promise(r => { letGo.cancel = r; }) };
      await press2('[data-act=cancel-ask]');
      for (let n = 0; n < 100 && !writeTo(`/agent/runs/${asks[0].run_id}/cancel`).length; n++) await pause(50);
      assert.equal(writeTo(`/agent/runs/${asks[0].run_id}/cancel`).length, 1, 'Cancel names the run it started');
      assert.equal(await js("document.querySelector('.stv-working').textContent.includes('Cancelling...')"), true, 'Cancel says so at once, before its call is answered');
      letGo.run(); await wait("document.body.textContent.includes('Cancelled. Nothing was changed.')");
      letGo.cancel(); cancelGate = null; await pause(400);
      assert.equal(await js("document.body.textContent.includes('Cancelled. Nothing was changed.') && !document.body.textContent.includes('Cancelling...')"), true, "The cancel's answer comes last and the result stays");
      // A pending change: before and after in the chat (row 30), then Compare cuts in the editor's look (row 47).
      await js("(() => { const b = document.querySelector('.stv-prompt-input'); b.value = 'Add many points'; b.dispatchEvent(new Event('input', { bubbles: true })); })()");
      await press2('.stv-send');
      await wait("!!document.querySelector('[data-act=before-after]')");
      await press2('[data-act=before-after]'); await wait("document.querySelectorAll('.stv-ba-pair').length >= 2");
      assert.match(await text('.stv-ba'), /Drawn without saving/, 'Before and after says nothing was saved');
      await capture('gaps-before-after-1440');
      await press2("[title='Compare cuts']");
      await wait("!!document.querySelector('.stv-cmp-cuts')");
      assert.equal(await js("[...document.querySelectorAll('.stv-cmp-cut')].map(n => n.dataset.side).join(',')"), 'before,after', 'Old cut beside New cut');
      assert.equal(await q('[data-act=use]'), true, 'The foot says Use the new cut'); assert.equal(await text('[data-act=keep]'), 'Keep the old cut');
      await capture('gaps-compare-1440');
      // Two pages on the same shot. Kairos proposes something for shot 1; the other page changes that shot and saves first. Apply is
      // refused here in the server's words, once; the proposal with the request typed for it stays, and nothing is changed.
      {
        const REQUEST = 'Add many points and a shorter title', THEIRS = 'Saved on the other page', MINE = 'My own words for this shot';
        const kept = { title: trackProject.beats[0].text, runs: review.runs.length }, applyIt = `[aria-label="Apply: ${REQUEST}"]`, field = `document.querySelector('.stv-shell [aria-label="Text"]')`;
        const type = (page, value) => page(`(() => { const n = ${field}; n.focus(); n.value = ${JSON.stringify(value)}; n.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
        const until = async (page, expression) => { for (let n = 0; n < 300; n++) { if (await page(expression)) return; await pause(50); } throw Error('Timed out: ' + expression); };
        const toasts = () => js("[...document.querySelectorAll('#toast-host .toast')].map(n => { const r = n.getBoundingClientRect(); return { text: n.textContent, whole: r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && n.scrollWidth <= n.clientWidth }; })");
        const quiet = () => js("(document.querySelectorAll('#toast-host .toast').forEach(n => n.remove()), true)");
        // The proposal is in Chat, the shot's fields are beside the Timeline.
        const section = key => `(document.querySelector('.stv-section[data-section=${key}]').click(), true)`, shot = "(document.querySelector('.stv-tab[data-tab=shot]').click(), true)";
        fixtureState.twoPages = true;
        await win.loadURL(base + '/#/studio/' + trackId); await wait("!!document.querySelector('.stv-shell .stv-tabs')");
        await js(`(() => { const b = document.querySelector('.stv-prompt-input'); b.value = ${JSON.stringify(REQUEST)}; b.dispatchEvent(new Event('input', { bubbles: true })); })()`);
        await press2('.stv-send'); await wait(`!!document.querySelector('${applyIt}')`);
        const other = new BrowserWindow({ width: 1440, height: 900, show: false, useContentSize: true, webPreferences: { offscreen: true, contextIsolation: true, nodeIntegration: false } });
        const there = code => other.webContents.executeJavaScript(code);
        try {
          await other.loadURL(base + '/#/studio/' + trackId); await until(there, "!!document.querySelector('.stv-shell .stv-tabs')");
          await there(section('tl')); await there(shot); await until(there, `!!${field}`);
          await type(there, THEIRS);
          for (let n = 0; n < 200 && trackProject.beats[0].text !== THEIRS; n++) await pause(50);
          assert.equal(trackProject.beats[0].text, THEIRS, 'The other page saved first');
          const version = trackProject.version, run = review.runs[0];
          await quiet(); await press2(applyIt); await wait("!!document.querySelector('#toast-host .toast.error')"); await pause(400);
          const said = await toasts(); await capture('two-pages-refused-1440');
          console.log('TWO PAGES refused: ' + JSON.stringify(said));
          assert.equal(said.length, 1, 'Said once'); assert.ok(said[0].whole, 'and whole, on the screen');
          assert.ok(said[0].text.endsWith(`The video changed since Kairos proposed this, and the change would overwrite your newer edits: Changed beat l1 (title "${THEIRS}"): text. Nothing was changed; ask again.`), said[0].text);
          assert.deepEqual([trackProject.version, trackProject.beats[0].text, run.status], [version, THEIRS, 'pending'], 'Nothing was changed');
          assert.equal(await js(`document.querySelector('${applyIt}').disabled`), false, 'The proposal still waits, with its buttons');
          assert.ok(await js(`[...document.querySelectorAll('.stv-chat .stv-you')].some(n => n.textContent === ${JSON.stringify(REQUEST)})`), 'and the request typed for it is there to read');
          // An edit of the same shot on this page, made from the older version, is refused too.
          await quiet(); await js(section('tl')); await js(shot); await wait(`!!${field}`); await type(js, MINE);
          await wait("[...document.querySelectorAll('.stv-shell .studio-error')].some(n => n.textContent)"); await pause(500);
          const now = await js(`({ field: ${field}.value, error: [...document.querySelectorAll('.stv-shell .studio-error')].map(n => n.textContent).filter(Boolean), page: document.body.innerText.includes(${JSON.stringify(MINE)}), fields: [...document.querySelectorAll('input,textarea')].filter(n => n.value.includes(${JSON.stringify(MINE)})).length })`);
          console.log('TWO PAGES second edit: ' + JSON.stringify(now)); await capture('two-pages-second-edit-1440');
          assert.equal(trackProject.beats[0].text, THEIRS, 'The other page is not overwritten');
          assert.deepEqual(now.error, [savedElsewhere(version)], 'The person reads what happened');
          // The newest version stands in the field; what was typed for the refused edit stays beside the message, to copy.
          const typed = () => js("(n => n && n.getClientRects().length ? [...n.querySelectorAll('code')].map(c => c.textContent) : null)(document.querySelector('.stv-shell .studio-typed'))");
          assert.equal(now.field, THEIRS, 'The page shows the newest version'); assert.deepEqual(await typed(), [MINE], 'What was typed can still be read');
          await js("(window.__copied = null, Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async t => { window.__copied = t; } } }), true)");
          await press2('.stv-shell .studio-typed [aria-label="Copy what you typed"]'); await wait('window.__copied !== null');
          assert.equal(await js('window.__copied'), MINE, 'and copied');
          // Nothing is unsaved now, so what leaves the page works at the first press: Compare, Delivery, Back. The typed text is still there after each.
          const editor = "!!document.querySelector('.stv-shell .stv-section') && !document.querySelector(\"[title='Compare cuts']\").disabled";
          for (const [press, there] of [["[title='Compare cuts']", "!!document.querySelector('.stv-cmp-notes')"], ["[title='Delivery check']", "!!document.querySelector('.stv-head-line')"], ["[title='Back to All videos']", "!document.querySelector('.stv-shell') && !!document.querySelector('.stu-lib')"]]) {
            await press2(press); await wait(there);
            await js(`(location.hash = '#/studio/${trackId}', true)`); await wait(editor);
            assert.deepEqual(await typed(), [MINE], 'Still there after ' + press);
          }
          // Render too: the first press on Workprint asks for the newest version, and nothing says a field is wrong.
          const asked = () => writeTo(`/api/videos/${trackId}/render`), workprint = "[...document.querySelectorAll('.stv-render-modes button')].find(b => b.textContent === 'Workprint')";
          const before = asked().length;
          await quiet(); await js("([...document.querySelectorAll('.stv-top button')].find(b => b.textContent.trim() === 'Render').click(), true)"); await wait(`!!${workprint}`);
          await js(`(${workprint}.click(), true)`); for (let n = 0; n < 100 && asked().length === before; n++) await pause(50);
          await pause(400); console.log('TWO PAGES render: ' + JSON.stringify([asked().slice(before).map(w => w.body), await toasts(), await js("document.querySelector('.stv-render').innerText.slice(0, 400)")])); await capture('two-pages-render-1440');
          assert.deepEqual(asked().slice(before).map(w => w.body), [{ aspect: '16:9', mode: 'workprint' }], 'Asked once, for the workprint');
          assert.equal(await js("document.body.innerText.includes('Fix the highlighted fields')"), false, 'No field is called wrong');
          assert.equal(trackProject.beats[0].text, THEIRS, 'The render is of the newest version'); assert.deepEqual(await typed(), [MINE], 'and the typed text is still there');
          assert.equal(await js("document.querySelector('.stv-shell .ste-status').dataset.state"), 'saved');
          await press2('.stv-shell .studio-typed [aria-label="Close what you typed"]'); assert.equal(await typed(), null, 'Closed by the person');
          assert.equal(trackProject.beats[0].text, THEIRS, 'and nothing of it was saved');
          // Compare pressed before the edit was saved: that press is the refused save, so the page stays and says so; the next press goes on.
          await js(section('tl')); await js(shot); await wait(`!!${field}`); trackProject.version++;
          await js(`(() => { const n = ${field}; n.focus(); n.value = 'Typed right before'; n.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector("[title='Compare cuts']").click(); return true; })()`);
          await wait("!!document.querySelector('.stv-shell .studio-typed code')"); await pause(500);
          assert.deepEqual([await typed(), await js("!!document.querySelector('.stv-cmp-notes')")], [['Typed right before'], false], 'The person sees it before anything goes on');
          await press2("[title='Compare cuts']"); await wait("!!document.querySelector('.stv-cmp-notes')");
          // The same with Render: that press is the refused save, so nothing is rendered; the next press renders.
          await js(`(location.hash = '#/studio/${trackId}', true)`); await wait(editor);
          await js(section('tl')); await js(shot); await wait(`!!${field}`); trackProject.version++; const rendered = asked().length; await quiet();
          await js(`(() => { const n = ${field}; n.focus(); n.value = 'Typed before Render'; n.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('.stv-tab[data-tab=render]').click(); ${workprint}.click(); return true; })()`);
          await wait("[...document.querySelectorAll('.stv-shell .studio-typed code')].some(n => n.textContent === 'Typed before Render')"); await pause(500);
          console.log('TWO PAGES render right before: ' + JSON.stringify([await toasts(), await js("[...document.querySelectorAll('.stv-shell .studio-error')].map(n => n.textContent).filter(Boolean)"), await js("document.querySelector('.stv-render').innerText.slice(0, 400)")]));
          const red = () => js("[...document.querySelectorAll('.stv-shell .studio-error')].map(n => n.textContent).filter(Boolean)"), whyNow = savedElsewhere(trackProject.version);
          assert.deepEqual([(await toasts()).map(t => t.text), await red()], [[whyNow], [whyNow]], 'The notice gives the same reason as the red line; no field is called wrong');
          await capture('two-pages-render-before-1440'); assert.equal(asked().length, rendered, 'Nothing is rendered from a refused edit');
          await js(`(${workprint}.click(), true)`); for (let n = 0; n < 100 && asked().length === rendered; n++) await pause(50);
          assert.equal(asked().length, rendered + 1, 'The next press renders');
          assert.deepEqual([await red(), await js("document.querySelector('.stv-shell .ste-status').dataset.state")], [[], 'saved'], 'Then the red line has gone'); assert.deepEqual(await typed(), ['Typed right before', 'Typed before Render'], 'and the typed words stay, of both refused edits');
          // Opened again, Compare cuts says the same as Apply before anything is pressed.
          await win.loadURL('about:blank'); await win.loadURL(base + '/#/studio/' + trackId); await wait("!!document.querySelector('.stv-shell .stv-section') && !document.querySelector(\"[title='Compare cuts']\").disabled");
          await press2("[title='Compare cuts']"); await wait("!!document.querySelector('.stv-cmp-notes')");
          assert.match(await text('.stv-cmp-notes'), /Apply would refuse this now: Changed beat l1/); assert.equal(await js("document.querySelector('[data-act=use]').disabled"), true, 'The new cut cannot be used');
          await capture('two-pages-compare-1440');
        } finally { other.destroy(); }
        // As it was, for the steps after this one.
        fixtureState.twoPages = false; trackProject.beats[0].text = kept.title; review.runs.splice(0, review.runs.length - kept.runs);
      }
      await win.loadURL(base + '/#/studio/' + trackId); await wait("!!document.querySelector('.stv-shell .stv-tabs')");
      await press2("[title='Delivery check']"); await wait("!!document.querySelector('.stv-head-line') && !!document.querySelector('.stv-check')");
      assert.match(await text('.stv-head-line'), /passed/, 'The delivery check leads with its count');
      await capture('gaps-delivery-1440');
      // Which cut a file shows (studio_file_cuts): the Render tab, History and the Delivery check, dark, light and narrow.
      {
        const now = trackProject.version, was = now - 1, wide = '16-9-v1.mp4', tall = '9-16-v1.mp4', work = '16-9-w1.mp4', was0 = features.studio_file_cuts;
        const older = { cut: was, state: 'older', name: `Layers 16x9 cut ${was}.mp4`, changed: { shots: [1], added: [], narration: [], removed: 0, order: false, parts: ['music'] } };
        features.studio_file_cuts = true; gapRenders.push(tall, work); fixtureState.fileCuts = { now, files: { [wide]: older, [tall]: older, [work]: older } }; trackProject.aspects = ['16:9', '9:16'];
        const themes = [['light', { mode: 'default' }], ['dark', { mode: 'color', color: '#1f1b18' }]], widths = [[1440, 900], [760, 1500], [390, 844]];
        for (const [theme, look] of themes) for (const [w, h] of widths) {
          win.setContentSize(w, h); await win.loadURL('about:blank');
          await win.loadURL(base + '/#/studio/' + trackId); await wait("!!document.querySelector('.stv-shell .stv-tabs')");
          await js(`import('/static/js/appearance.js').then(m => { m.updateAppearance(${JSON.stringify(look)}); return true; })`); await pause(300);
          await press2('.stv-tab[data-tab=render]'); await wait("!!document.querySelector('.stv-cut-line') && !document.querySelector('.stv-cut-line').hidden");
          assert.match(await text('.stv-cut-line'), new RegExp(`^These files show cut ${was}Changed since: shot 01, musicRender cut ${now}$`));
          assert.equal(await js("[...document.querySelectorAll('.stv-render-file .stv-chip')].filter(n => n.textContent === 'Older').length"), 3, 'Every file says Older');
          await noOverflow(); await js("document.querySelector('.stv-cut-line').scrollIntoView({ block: 'nearest' })"); await capture(`cuts-render-${theme}-${w}`);
          await press2('.stv-tab[data-tab=history]'); await wait("document.querySelectorAll('.stv-cut-row').length === 3");
          assert.equal(await js("[...document.querySelectorAll('.stv-cut-row')].map(n => !!n.querySelector('.stv-cut-files')).join()"), 'false,true,false', 'The files stand under the cut they show');
          await noOverflow(); await capture(`cuts-history-${theme}-${w}`);
          await press2("[title='Delivery check']"); await wait("!!document.querySelector('.stv-cut-host .stv-cut-line')");
          assert.match(await text('.stv-cut-host .stv-cut-line'), new RegExp(`^This file shows cut ${was}`)); assert.equal(await text('[data-act=save-copy]'), `Save cut ${was}`);
          await noOverflow(); await capture(`cuts-delivery-${theme}-${w}`);
        }
        await js("import('/static/js/appearance.js').then(m => { m.updateAppearance({ mode: 'default' }); return true; })"); await pause(300);
        // Kairos restarts with the editor open: a render it no longer knows is stopped, and the line with its button comes back.
        fixtureState.goneJob = { id: 'gone', kind: 'render', aspect: '16:9', mode: 'master', version: now, status: 'rendering 40/100', known: true };
        fixtureState.fileCuts = { now, checked: true, files: { [wide]: older, [tall]: { ...older, state: 'current', cut: now }, [work]: older } };
        await win.loadURL('about:blank'); await win.loadURL(base + '/#/studio/' + trackId); await wait("!!document.querySelector('.stv-shell .stv-tabs')");
        await press2('.stv-tab[data-tab=render]'); await wait("/40%/.test(document.querySelector('.stv-render-job[data-job=gone]')?.textContent || '')"); await pause(600);
        assert.equal(await js("document.querySelector('.stv-cut-line').hidden"), true, 'It is being made: no line');
        fixtureState.goneJob.known = false;
        await wait("/Stopped$/.test(document.querySelector('.stv-render-job[data-job=gone]')?.textContent || '')");
        assert.match(await text('.stv-cut-line'), new RegExp(`^16:9 shows cut ${was}.*Render 16:9, cut ${now}$`)); assert.equal(await js("document.querySelector('.stv-cut-line').hidden"), false);
        await js("document.querySelector('.stv-cut-line').scrollIntoView({ block: 'nearest' })"); await capture('cuts-stopped-390');
        await press2("[title='Delivery check']"); await wait("!!document.querySelector('.stv-check')"); await capture('cuts-delivery-checked-390');
        // On a narrow page what a check found stands on a line of its own, never squeezed beside its name.
        assert.equal(await js("[...document.querySelectorAll('.stv-check')].every(row => row.querySelector('.stv-check-words').getBoundingClientRect().width > row.clientWidth * .8)"), true, 'The words have room');
        win.setContentSize(1440, 900); await pause(400); await capture('cuts-delivery-checked-1440');
        fixtureState.goneJob = null;
        // The words beside Upload a video name the rate and size that are kept (studio_smooth_film).
        for (const [on, words] of [[true, 'at most 1920 pixels'], [false, 'at most 1280 pixels']]) {
          features.studio_smooth_film = on; await win.loadURL('about:blank'); await win.loadURL(base + '/#/studio/' + trackId); await wait("!!document.querySelector('.stv-shell .stv-tabs')");
          await press2('.stv-tab[data-tab=assets]'); await wait(`document.querySelector('.studio-view').textContent.includes(${JSON.stringify(words)})`);
        }
        features.studio_file_cuts = was0; gapRenders.splice(gapRenders.indexOf(tall), 2); fixtureState.fileCuts = null; trackProject.aspects = ['16:9']; win.setContentSize(1440, 900);
      }
      await win.loadURL(base + '/#/studio/' + trackId); await wait("!!document.querySelector('.stv-shell .stv-tabs')");
      // A sound clip: solo, a linked fade, snap to a word and the short-source prompt (row 36).
      await press2('.ste-tclip[data-clip-kind=sound]'); await wait("!!document.querySelector('[data-group=sound-edit]')");
      await wait("document.querySelectorAll('[data-choice]').length === 4");
      assert.equal(await js("[...document.querySelectorAll('[data-choice]')].some(b => b.getAttribute('aria-pressed') === 'true' || b.classList.contains('stv-gold'))"), false, 'The short-source prompt has no default');
      await press2('[data-act=snap-word]'); await wait("/Snapped|No word/.test(document.querySelector('[data-group=sound-edit]')?.textContent || '')");
      await press2('[data-act=link-fade]');
      for (let n = 0; n < 200 && !lastTracks()?.flatMap(t => t.clips).some(c => c.kind === 'sound' && c.link?.to); n++) await pause(50);
      assert.ok(lastTracks().flatMap(t => t.clips).some(c => c.kind === 'sound' && c.link?.to), 'A linked fade is saved on the sound clip');
      await capture('gaps-sound-1440');
      // Solo: the preview asks for only the soloed sounds and says so (row 36).
      soloReads.length = 0;
      await wait("!!document.querySelector('[aria-label=\"Solo this sound\"]')");
      await press2('[aria-label="Solo this sound"]');
      for (let n = 0; n < 200 && !soloReads.length; n++) await pause(50);
      assert.ok(soloReads.includes(trackId), 'The preview asks for the soloed sounds only');
      assert.ok(lastTracks().flatMap(t => t.clips).some(c => c.kind === 'sound' && c.solo), 'Solo is saved on the clip');
      await wait("/Solo is on/.test(document.querySelector('.ste-sound-note')?.textContent || '')");
      // The short-source answer is sent to the server with the clip and the version it was chosen at (row 36).
      await wait("document.querySelectorAll('[data-choice]').length === 4");
      await press2('[data-choice=shorten]');
      for (let n = 0; n < 200 && !writeTo('/audio-edit/short').length; n++) await pause(50);
      const answer = writeTo('/audio-edit/short')[0]?.body;
      assert.ok(answer, 'The short-source answer was sent');
      assert.equal(answer.choice, 'shorten');
      assert.ok(answer.clip && Number.isInteger(answer.base_version), 'It names the clip and the version: ' + JSON.stringify(answer));
      // Trim loupe (row 31): while a shot's edge is dragged it says the frame and the change, then goes away.
      await win.loadURL(base + '/#/studio/' + trackId); await wait("!!document.querySelector('.stv-shell .stv-tabs')");
      await js("[...document.querySelectorAll('.stv-sections [role=tab]')].find(b => /Timeline/.test(b.textContent)).click()");
      await wait("!!document.querySelector('.ste-clip[data-index=\"1\"] [data-trim]')");
      await pause(400);
      assert.equal(await js("document.querySelector('.stv-loupe').hidden"), true, 'No loupe until a trim');
      const edge = await box('.ste-clip[data-index="1"] [data-trim]'), span = (await box('.ste-clip[data-index="1"]')).w;
      await mouse('mouseMoved', edge.cx, edge.cy); await mouse('mousePressed', edge.cx, edge.cy);
      for (let i = 1; i <= 6; i++) { await debug.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: edge.cx + span * .3 * i / 6, y: edge.cy, button: 'left', buttons: 1 }); await pause(20); }
      assert.equal(await js("document.querySelector('.stv-loupe').hidden"), false, 'The loupe shows during the trim');
      assert.match(await text('.stv-loupe'), /End at frame \d+.*\d+\.\d\d s.*[+-]\d+ frames?/, 'Frame, length and change');
      await capture('gaps-loupe-1440');
      const putsAtTrim = writeTo(`/api/videos/${trackId}`, 'PUT').length;
      await mouse('mouseReleased', edge.cx + span * .3, edge.cy);
      for (let n = 0; n < 200 && writeTo(`/api/videos/${trackId}`, 'PUT').length === putsAtTrim; n++) await pause(50);
      await pause(600);
      assert.equal(await js("document.querySelector('.stv-loupe').hidden"), true, 'and leaves with the drag');
      // Stable reorder (row 31): the same shot ids in a new order, and the moved shot stays the chosen one.
      const beforeIds = trackProject.beats.map(b => b.id);
      const moved = await box('.ste-clip[data-index="0"]'), end = await box('.ste-clip[data-index="2"]');
      const putsBefore = writeTo(`/api/videos/${trackId}`, 'PUT').length;
      await drag({ x: moved.cx, y: moved.cy }, { x: end.x + end.w * .8, y: end.cy });
      for (let n = 0; n < 200 && writeTo(`/api/videos/${trackId}`, 'PUT').length === putsBefore; n++) await pause(50);
      const afterIds = writeTo(`/api/videos/${trackId}`, 'PUT').at(-1).body.beats.map(b => b.id);
      assert.deepEqual(afterIds, [beforeIds[1], beforeIds[2], beforeIds[0]], 'The first shot went to the end');
      await wait("document.querySelector('.ste-clip.selected')?.dataset.index === '2'");
      // Everything the old tool bar had is reached with the pointer: Ripple, the work area, an empty track, the shortcuts
      // list and each track's own controls. Each press lands on what is drawn there, so a hidden control fails.
      {
        const openTimeline = async () => {
          await win.loadURL('about:blank'); await win.loadURL(base + '/#/studio/' + trackId); await wait("!!document.querySelector('.stv-shell .stv-tabs')");
          await js("[...document.querySelectorAll('.stv-sections [role=tab]')].find(b => /Timeline/.test(b.textContent)).click()");
          await wait("!!document.querySelector('.stv-tools') && !!document.querySelector('[data-track-head]')"); await devtools(); await pause(400);
        };
        const spot = async (find, what) => {
          const at = await js(`(() => { const n = ${find}; if (!n) return null; n.scrollIntoView({ block: 'nearest', inline: 'nearest' }); const r = n.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2, hit = document.elementFromPoint(x, y); return { x, y, w: r.width, h: r.height, hit: !!hit && n.contains(hit) }; })()`);
          assert.ok(at, what + ' is on the page'); assert.ok(at.hit && at.w >= 16 && at.h >= 16, what + ' can be pressed: ' + JSON.stringify(at));
          return at;
        };
        const reach = async (find, what) => tap(await spot(find, what));
        const tool = label => `document.querySelector('.stv-tools [aria-label="${label}"]')`;
        const item = words => `[...document.querySelectorAll('.stv .stu-menu .stu-menu-item')].find(n => n.firstElementChild.textContent === ${JSON.stringify(words)} && !n.disabled)`;
        const fromMenu = async (...path) => { await reach(tool('More timeline tools'), 'More timeline tools'); for (const words of path) await reach(item(words), words); };
        const tracksWhere = async (test, what) => {
          for (let n = 0; n < 200 && !(lastTracks() && test(lastTracks())); n++) await pause(50);
          assert.ok(test(lastTracks() || []), what + ': ' + JSON.stringify(lastTracks())); await pause(150);
        };
        await openTimeline();
        // Ripple says whether it is on, stays as it was left, and one left on can be turned off.
        const ripple = () => js(tool('Ripple delete') + ".getAttribute('aria-pressed')");
        assert.equal(await ripple(), 'false'); await reach(tool('Ripple delete'), 'Ripple'); assert.equal(await ripple(), 'true', 'Ripple turns on');
        await openTimeline(); assert.equal(await ripple(), 'true', 'and is still on when the video is opened again');
        await reach(tool('Ripple delete'), 'Ripple'); assert.equal(await ripple(), 'false', 'and turns off');
        // The work area: start, end and clear.
        const work = () => js("(() => { const n = document.querySelector('.ste-workarea'); return n.hidden ? null : [parseFloat(n.style.left), parseFloat(n.style.width)]; })()");
        const ruler = await box('.ste-lane.ste-ruler'), shotTwo = await box('.ste-clip[data-index="1"]');
        assert.equal(await work(), null, 'No work area yet');
        await tap({ x: shotTwo.x + 2, y: ruler.cy }); await fromMenu('Start it at the playhead (I)');
        await tap({ x: shotTwo.x + shotTwo.w - 4, y: ruler.cy }); await fromMenu('End it at the playhead (O)');
        const span = await work(); assert.ok(span && Math.abs(span[1] - (shotTwo.w - 6)) < 12, 'The work area is what was marked: ' + JSON.stringify([span, shotTwo]));
        await reach(tool('More timeline tools'), 'More timeline tools'); await capture('gaps-timeline-tools-1440');
        assert.match(await text('.stv .stu-menu-heading'), /^Work area \d\d:\d\d\.\d\d to \d\d:\d\d\.\d\d$/, 'The menu says the range');
        await reach(item('Clear it (Alt + X)'), 'Clear the work area'); assert.equal(await work(), null, 'Cleared');
        // The shortcuts list.
        await fromMenu('Keyboard shortcuts (?)'); assert.equal(await js("document.querySelector('.ste-sheet').open"), true, 'The shortcuts list opens');
        await js("document.querySelector('.ste-sheet').close()");
        // Every track head: a name that has room to be read, and three buttons that can be pressed and work.
        const heads = await js("[...document.querySelectorAll('[data-track-head]')].map(n => n.dataset.trackHead)");
        for (const t of heads) {
          assert.ok((await spot(`document.querySelector('[data-track-name=${t}]')`, 'The name of ' + t)).w >= 60, 'The name of ' + t + ' has the head\'s width');
          for (const action of ['hidden', 'locked', 'remove']) await spot(`document.querySelector('[data-track-head=${t}] [data-track-action=${action}]')`, action + ' on ' + t);
        }
        const first = heads[0], on = action => tracks => !!tracks.find(t => t.id === first)?.[action];
        for (const action of ['hidden', 'locked']) {
          const button = `document.querySelector('[data-track-head=${first}] [data-track-action=${action}]')`;
          assert.equal(await js(button + ".getAttribute('aria-pressed')"), 'false');
          await reach(button, action); await tracksWhere(on(action), action + ' is saved');
          await reach(button, action + ' again'); await tracksWhere(tracks => !on(action)(tracks), action + ' is undone');
        }
        // An empty track of each kind; the menu also has each track's own controls, for a page too narrow for the heads.
        for (const [words, kind] of [['Add an overlay track', 'overlay'], ['Add a sound track', 'audio']]) {
          await fromMenu(words); await tracksWhere(tracks => tracks.length === heads.length + 1, words);
          const made = lastTracks().find(t => !heads.includes(t.id)); assert.equal(made.kind, kind); assert.deepEqual(made.clips, [], 'It is empty');
          await js("document.querySelector('.stv').style.width = '540px'"); await pause(300);
          assert.ok((await box('.ste-tl-heads')).w < 2, 'The heads are hidden on a narrow page');
          const its = test => tracks => test(tracks.find(t => t.id === made.id));
          await fromMenu(made.name, kind === 'audio' ? 'Mute' : 'Hide'); await tracksWhere(its(t => t.hidden), 'Hidden from the menu');
          await fromMenu(made.name, 'Lock'); await tracksWhere(its(t => t.locked), 'Locked from the menu');
          await fromMenu(made.name, 'Unlock'); await tracksWhere(its(t => !t.locked), 'Unlocked from the menu');
          await fromMenu(made.name, 'Rename'); await spot("document.querySelector('.ste-head-rename')", 'The name being changed');
          await js("document.querySelector('.ste-head-rename').value = 'Spare'"); await debug.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
          await tracksWhere(its(t => t.name === 'Spare'), 'Renamed from the menu');
          await fromMenu('Spare', 'Remove'); await tracksWhere(tracks => tracks.length === heads.length, 'Removed from the menu');
          await js("document.querySelector('.stv').style.width = ''"); await pause(300);
        }
      }
      // A model switch (row 17): picking another model in the prompt bar's card says what is sent and what never is.
      await press2('#stv-model-btn'); await wait("!!document.querySelector('.mep-pop:not([hidden])')");
      if (await js("document.querySelector('.mep-pop:not([hidden])').dataset.face === 'effort'")) await press2('.mep-pop:not([hidden]) .mep-model');
      await wait("document.querySelectorAll('.mep-pop:not([hidden]) .mep-opt:not(.mep-action):not(.cur)').length > 0");
      await js("document.querySelector('.mep-pop:not([hidden]) .mep-opt:not(.mep-action):not(.cur)').click()");
      await wait("!!document.querySelector('.stv-switch-note:not([hidden])')");
      const note = await text('.stv-switch-note');
      assert.match(note, /Switching to/, 'Names the model being switched to');
      assert.match(note, /Sends.*Your request and the shot you chose/, 'What is sent');
      assert.match(note, /Never sends.*Your other chats/, 'What is never sent');
      // The note stands on its own: nothing of the timeline paints through it.
      assert.equal(await js("(() => { const n = document.querySelector('.stv-switch-note').getBoundingClientRect(); return [.25, .5, .75].every(x => [.2, .5].every(y => { const hit = document.elementFromPoint(n.x + n.width * x, n.y + n.height * y); return !!hit?.closest('.stv-switch-note, .mep-pop'); })); })()"), true, 'Nothing covers the switch note');
      await js("document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))"); await pause(200);
      await capture('gaps-switch-1440');
      await press2('.stv-switch-note [aria-label=Dismiss]');
      assert.equal(await js("document.querySelector('.stv-switch-note').hidden"), true, 'and it can be dismissed');
      await capture('gaps-final-1440');
      // Look and fix, with who can look (studioLookFix.js; its own checks: ui-smoke --studio-lookfix-only): the Shot tab's button
      // opens it, a connection that cannot be sent pictures is not a choice, and Cancel starts nothing.
      await press2('.stv-tab[data-tab=shot]'); await wait("[...document.querySelectorAll('.stv-shell button')].some(n => n.textContent.trim() === 'Look and fix')");
      await js("[...document.querySelectorAll('.stv-shell button')].find(n => n.textContent.trim() === 'Look and fix').click()");
      await wait("document.querySelector('.slf-cost')?.textContent.includes('at most 4 looks')");
      assert.deepEqual(await js("[...document.querySelectorAll('.slf-row')].map(r => [r.querySelector('.slf-name').textContent, r.querySelector('input').disabled, r.querySelector('.slf-why').textContent])"), [['Test model', true, 'Cannot be sent pictures.']]);
      assert.ok(await js("[...document.querySelectorAll('.slf-panel button')].some(n => n.textContent === 'Run the checks only')"), 'With nobody to look, it offers the checks');
      await wait("[...document.querySelectorAll('.slf-panel .slf-hint')].some(n => !n.hidden && n.textContent === 'The video changed since the last look, so that one no longer counts.')");
      await js("[...document.querySelectorAll('.slf-panel button')].find(n => n.textContent === 'Cancel').click()"); await wait("!document.querySelector('.slf-panel')");
      assert.equal(writes.filter(w => w.path.endsWith('/lookfix')).length, 0, 'Cancel starts no run');
      // Back to the legacy editor for the rest of the suite: every part off again, the mocks quiet.
      // Retry on a creation that failed opens its shot plan, which is being made again; the page starts no second plan.
      await win.loadURL('about:blank');
      fixtureState.studioEditor.jobs.push({ ...fixtureState.studioEditor.jobs[1], id: 'job_plan', kind: 'create', state: 'failed', error: { class: 'plan', detail: 'The model did not answer.' } });
      writes.length = 0;
      await win.loadURL(base + '/#/studio/' + trackId); await wait("!!document.querySelector('.stv-shell .stv-tabs')");
      await press2('.stv-tab[data-tab=render]'); await wait("!!document.querySelector('.stv-job[data-job=job_plan] [data-act=retry-job]')");
      assert.match(await text('.stv-job[data-job=job_plan]'), /The model did not answer\./, 'A failed job says why in words');
      await press2('.stv-job[data-job=job_plan] [data-act=retry-job]');
      await wait("location.pathname.startsWith('/tab/studio/plan-') && document.querySelectorAll('.stu-shot').length === 3");
      assert.equal(writes.filter(w => w.method === 'POST' && w.path.endsWith('/plan')).length, 0, 'Only the retry asks the model');
      Object.assign(features, asBefore);
      fixtureState.studioEditor = null; gapRenders.length = 0;
      await js("import('/static/js/api.js').then(m => { m.clearSharedReads(); return true; })");
      win.setContentSize(1440, 1000);
      assert.deepEqual(errors, [], 'No missing fixtures: ' + errors.join(', '));
    }
    // Finished videos from chats stand beside the projects: the same cards, played in the media viewer, never opened as a project.
    features.studio_chat_videos = true;
    const oldUpdated = project.updated; project.updated = Date.now() / 1000 - 90;
    await win.loadURL(base + '/#/studio'); await js("document.getElementById('onboarding-overlay')?.classList.add('hidden')");
    const recentNow = "[...document.querySelectorAll('.stu-recent-card')].map(c => c.querySelector('strong').textContent.slice(0, 11) + '|' + (c.querySelector('.stu-recent-from')?.textContent || ''))";
    await wait(`${recentNow}.length === 3`);
    // The pictures come while the player is open: the card stays, and closing the player gives the keyboard its place back.
    const keepsPlace = async (card, button) => {
      assert.equal(films.reads, 1, 'The pictures are still being made');
      await js(`(() => { window.__card = document.querySelector('${button}'); window.__card.focus(); window.__card.click(); })()`);
      await wait("!!document.querySelector('.media-viewer')"); await wait(`!!document.querySelector('${card} img[src*="finished"]')`);
      assert.equal(await js("(() => { document.querySelector('.media-viewer [aria-label=\"Close viewer\"]').click(); return !document.querySelector('.media-viewer') && window.__card.isConnected && document.activeElement === window.__card; })()"), true, 'The keyboard is back on the same card');
    };
    await keepsPlace('.stu-recent-card', '.stu-recent-card');
    assert.deepEqual(await js(recentNow), ['The harbour|From a chat', `${project.title.slice(0, 11)}|`, 'Bakery open|From a chat'], 'Recent: the three newest, films and projects together by date');
    await wait("document.querySelectorAll('.stu-recent-card img.studio-thumbnail[src*=\"finished\"]').length === 2 && [...document.querySelectorAll('.stu-recent-card img')].every(i => i.complete && i.naturalWidth)");
    assert.equal(films.reads, 2, 'Read again once, for the pictures, and then no more');
    assert.equal(await js("document.querySelector('.stu-recent-card .stu-recent-length').textContent"), '0:42');
    assert.equal(await js("(() => { const m = [...document.querySelectorAll('.stu-recent-card .stu-media')].map(n => n.getBoundingClientRect()); return m.every(r => Math.abs(r.width - m[0].width) < 1 && Math.abs(r.height - m[0].height) < 1 && Math.abs(r.top - m[0].top) < 1); })()"), true, 'The same picture size as a project');
    assert.equal(await js("[...document.querySelectorAll('.stu-recent-card strong')].at(-1).textContent"), MARKUP);
    assert.equal(await js("document.querySelectorAll('.stu-recent-card b, .stu-recent-card img[src=\"x\"]').length + (window.__ran || 0)"), 0, 'A title is drawn as plain text');
    await noOverflow(); await labels(); await capture('chat-videos-home');
    await js("document.querySelector('.stu-recent-card').click()");
    await wait("!!document.querySelector('.media-viewer video')");
    assert.equal(await js("document.querySelector('.media-viewer-name').textContent"), films.list[0].title);
    assert.deepEqual(await js("(() => { const s = document.querySelector('.media-viewer-save'); return [new URL(s.href).pathname, s.getAttribute('download')]; })()"), ['/generated-files/0123456789ab_clip.webm', 'clip.webm'], 'Save downloads the file');
    await wait("document.querySelector('.media-viewer video').readyState >= 1"); await capture('chat-videos-player');
    await js("window.__went = []; document.addEventListener('jarvis:navigate', e => { window.__went.push(e.detail); e.stopImmediatePropagation(); }, true)");
    await js("document.querySelector('.media-viewer-chat').click()");
    assert.equal(await js("!document.querySelector('.media-viewer')"), true, 'Open chat closes the player');
    assert.deepEqual(await js("(({ tab, sessionId }) => [tab, sessionId])(window.__went.at(-1))"), ['chat', 'chat-harbour']);
    films.reads = 0; await js("import('/static/js/api.js').then(m => { m.clearSharedReads(); return true; })");     // not the home's answer of a moment ago
    await js("document.querySelector('.stu-open-library').click()");
    await wait("document.querySelectorAll('.stu-av-film').length === 3");
    await keepsPlace('.stu-av-film', '.stu-av-film .stu-card-hit');
    assert.deepEqual(await js("[...document.querySelectorAll('.stu-av-grid > article')].map(c => c.querySelector('.stu-card-title').textContent.slice(0, 7))"), ['The har', project.title.slice(0, 7), 'Bakery ', 'An old '], 'All videos, newest first');
    assert.equal(await js("document.querySelector('.stu-av-film .stu-av-line').textContent.startsWith('From a chat · ')"), true);
    assert.equal(await js("document.querySelector('.stu-av-filter[data-filter=all] .stu-av-count').textContent"), '4', 'Counted with the projects');
    await noOverflow(); await labels(); await capture('chat-videos-all');
    const goTo = async at => { await js(`document.querySelectorAll('.stu-av-film .stu-card-hit')[${at}].click()`); await wait("!!document.querySelector('.media-viewer')");
      assert.equal(await js("document.querySelector('.stu-side').hidden"), true, 'A film plays; it opens no project panel');
      await js("document.querySelector('.media-viewer-chat').click()"); return js("window.__went.at(-1)"); };
    await js("document.querySelectorAll('.stu-av-film .stu-card-hit')[1].click()"); await wait("!!document.querySelector('.media-viewer')");
    assert.equal(await js("document.querySelector('.media-viewer-name').textContent"), MARKUP);
    assert.equal(await js("document.querySelectorAll('.stu-av-film b, .stu-av-film img[src=\"x\"], .media-viewer b, .media-viewer img[src=\"x\"]').length + (window.__ran || 0)"), 0, 'A title is drawn as plain text');
    const bakery = await goTo(1), old = await goTo(2);
    assert.deepEqual([bakery.tab, bakery.agentId, bakery.sessionId], ['botsShell', 'bot-baker', 'chat-bakery'], "A bot's film opens its conversation");
    assert.deepEqual([old.tab, old.roomId], ['botsRoom', 'room-old'], "A room's film opens the room");
    await js("document.querySelector('.stu-av-filter[data-filter=draft]').click()");
    assert.equal(await js("document.querySelectorAll('.stu-av-film').length"), 0, 'No film is a draft');
    await js("document.querySelector('.stu-av-filter[data-filter=ready]').click()");
    assert.equal(await js("document.querySelectorAll('.stu-av-film').length"), 3, 'A finished film is ready');
    await js("document.querySelector('.stu-av-filter[data-filter=all]').click()"); await edit('Search videos', 'bakery');
    assert.deepEqual(await js("[...document.querySelectorAll('.stu-av-grid > article .stu-card-title')].map(n => n.textContent)"), [MARKUP], 'Search finds films too');
    await edit('Search videos', '');
    win.setContentSize(390, 900); await pause(350); await noOverflow(); await capture('chat-videos-all-phone');
    await win.loadURL(base + '/#/studio'); await wait("document.querySelectorAll('.stu-recent-from').length === 2"); await noOverflow(); await capture('chat-videos-home-phone');
    win.setContentSize(1440, 1000); project.updated = oldUpdated; features.studio_chat_videos = false;
    // Deep-link a fresh shell load.
    await win.loadURL(base + '/#/studio/' + id); await wait("!!document.querySelector('.studio-stage canvas')");
    enabled = false;
    // The server's answer changed with no change event: drop the page's one-second share of its start-up read.
    await js("import('/static/js/api.js').then(m => { m.clearSharedReads(); return true; })");
    await js(`(async()=>{const m=await import('/static/js/chatContent.js');const b=document.createElement('div');document.querySelector('.studio-view').prepend(b);m.renderMessageBody(b,'[Video: Spring season](/videos/${id})','s1')})()`);
    // The video's card is the one card for each thing Kairos makes (chat_deliverable_cards, on; chatDeliverableCard.js videoCard).
    const turnOn = `[...document.querySelectorAll('.studio-view [data-video="${id}"] button')].find(b=>b.textContent==='Turn on Studio')`;
    await wait(`!!${turnOn}`); assert.equal(await js("document.querySelectorAll('.video-card-link').length"), 0, 'one card, not the one before beside it');
    await js(`${turnOn}.click()`);
    await wait("document.querySelector('.tool-store-search')?.value==='Studio'");
    assert.ok(await js("[...document.querySelectorAll('.tool-store-filters button')].some(b=>b.textContent==='Tabs'&&b.getAttribute('aria-pressed')==='true')"));
    assert.deepEqual(errors, []); assert.deepEqual(outside, []);
    console.log(JSON.stringify({ ok: true, output, writes: writes.length, checks: ['projects', 'FFmpeg banner', 'docked panes', 'safe-area guides', 'live canvas', 'edit and PUT', 'inline validation', 'reorder', 'undo',
      'timeline clip sizes', 'zoom button, keys and fit', 'playhead drag', 'snapping and Shift', 'clip selection opens the inspector', 'clip drag reorder', 'edge trim in half bars',
      'Space, J/K/L, frame steps, beat edges, I/O, Alt+X, Delete, Ctrl+D, Ctrl+Z, Ctrl+Shift+Z, Ctrl+Y, Alt+arrows, N, G, ?', 'keys in fields', 'aspect', 'render progress', 'downloads',
      'look and fix: estimate dialog, cancel, start, job label, summary, run page link', 'history confirmation', 'pane persistence per person', 'both themes', 'phone stacked view', 'scene inspector round trip', 'scene undo and redo', 'stage inspector round trip', 'voxel and story forms: unchanged on open, real input, exact schema, line toggles speaker and hold', 'cast picker', 'waveform and music lanes',
      'chat card', 'recovery', 'long video chapters, markers, plan gate and resume', '3D preview under the real policy',
      'tracks: add, drag, trim both edges, split, lanes, lock, hide, ripple, undo, sound, image', 'Ask Kairos: comment pin, run, undo, dry run',
      'audit gaps (video shell, every host feature on): cursor frame, Render tab, job cancel and retry, host line and behind, test frames, Ask scope and run id, Cancel, before and after, Compare cuts, Delivery check, sound edit',
      'every control of the old tool bar reached in the new editor: Ripple, work area, empty tracks, shortcuts, track heads',
      'step 5: track rename in place, canvas move, snap guide, nudges, scale, turn, keyframes (A, drag, row drag, copy, paste, delete, [ ], ease)',
      'step 6: frame rate, WebM and GIF exports', 'S7: shot list cards, thumbnails, open, regenerate, reorder, V, workprint/master switch and route, Delivery tab, sound in sync', 'step 7: video clip with its sound, frame drawn, word caption style and narrate', 'deep link', 'Studio enable handoff', '1440 and 390', 'labels', 'offline'] }));
  } catch (error) {
    console.error(error.stack);
    if (win && !win.isDestroyed()) fs.writeFileSync(path.join(output, 'failure.png'), (await win.webContents.capturePage()).toPNG());
    console.error(JSON.stringify({ errors, outside, output })); process.exitCode = 1;
  } finally { cleanup(); exitAfterFlush(process.exitCode || 0); }
}).catch(error => { console.error(error); cleanup(); exitAfterFlush(1); });
