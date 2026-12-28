// A recording of an app as a shot, in the real editor with made-up data: node scripts/run-electron-test.cjs studio-screen-checks
// Every state of the approved board "Kairos Studio: apps in motion": nothing recorded, recording, new, used with its zooms, stopped,
// refused, Kairos asks; the shot plan's kinds and notices, how the film opens and ends; the timeline's Screen lane; the video's chat; narrow; both looks. Also the editor's model button.
const fs = require('node:fs'), path = require('node:path'), root = path.resolve(__dirname, '..');
if (!process.versions.electron) {
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const result = require('node:child_process').spawnSync(process.env.JARVIS_ELECTRON_BINARY || require('../electron/node_modules/electron'), [__filename], { env, stdio: 'inherit', windowsHide: true, timeout: 420000 });
  if (result.error) console.error(result.error.message);
  process.exit(result.status ?? 1);
}
const { app, BrowserWindow, session } = require('electron');
const { exitAfterFlush } = require('./electron-exit.cjs');
const http = require('node:http'), assert = require('node:assert/strict'), slots = require('./electron-slots.cjs');
const state = { empty: false }, { fixture } = require('../demo/fixtures.js')({ state });
const output = path.join(root, 'data/ui-review', 'studio-screen-' + Date.now());
require('./run-isolation.cjs').sweepOldRuns(output);
let heldSlot = null, slotBase = null, win, server, failModels = true;
const errors = [], outside = [], writes = [], pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const id = 'abcdef123456', first = 'rec-0123456789ab', second = 'rec-ba9876543210';
const features = Object.fromEntries([...new Set(fs.readFileSync(path.join(root, 'tabs/studio/routes.py'), 'utf8').split('def features(')[1].split('return {')[0].match(/"[a-z0-9_]+"/g))].map(n => [n.slice(1, -1), state.hostOn(n.slice(1, -1))]));
features.studio_screen_recordings = true;

// -- made-up film, recordings and takes --
const target = (role, name) => ({ role, name });
const steps = [{ do: 'open' }, { do: 'click', target: target('button', 'Search') }, { do: 'type', text: 'fern' }, { do: 'click', target: target('button', 'First plant') }, { do: 'click', target: target('button', 'Water now') }];
const words = ['Open it', 'Click Search', 'Type “fern”', 'Click First plant', 'Click Water now'].map((w, i) => ({ do: steps[i].do, words: w }));
const now = Date.now() / 1000, shot = (key, kind, text, bars, more = {}) => ({ id: key, kind, text, bars, ...more });
const project = { id, owner: 'local', title: 'Sprigbook tour', look: 'sport', bpm: 120, fps: 30, aspects: ['16:9', '9:16'], music: { mood: 'calm', volume: .5 }, version: 2, updated: now, created: now, beats: [
  shot('one', 'title', 'Sprigbook', 2), shot('two', 'statement', 'Your garden, planned', 2.5), shot('three', 'screen', 'Find any plant', 1, { seconds: 4, screen: { source: { kind: 'make', id: 'make-sprigbook' }, steps } }),
  shot('four', 'screen', 'Water on time', 1, { seconds: 4, screen: { source: { kind: 'demo' }, steps: steps.slice(0, 2) } }), shot('five', 'list', '', 2, { items: ['Plan', 'Plant', 'Water'] }), shot('six', 'end', 'See you in the garden', 2)] };
const recording = seconds => ({ view: { width: 1280, height: 720 }, size: [2560, 1440], fps: 30, seconds, sample: false, index: Array.from({ length: seconds * 30 }, (_, i) => Math.floor(i / 30)), pointer: Array.from({ length: seconds * 30 }, (_, i) => [300 + i * 2, 90 + i]),
  events: [{ t: 1.4, kind: 'down', x: 640, y: 90, target: { name: 'Search', box: [400, 60, 480, 52] } }, { t: 3.6, kind: 'down', x: 640, y: 180, target: { name: 'First plant', box: [410, 150, 460, 60] } }, { t: 6.4, kind: 'down', x: 900, y: 560, target: { name: 'Water now', box: [820, 520, 180, 60] } }], marks: [] });
const third = 'rec-cccccccccccc', recordings = { [first]: recording(9), [second]: recording(8), [third]: { ...recording(6), view: { width: 390, height: 844 }, size: [780, 1688], events: [], marks: [] } };
const picture = n => `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" font-family="sans-serif"><rect width="1280" height="720" fill="#f2f4ec"/><rect width="200" height="720" fill="#e3ead9"/><text x="30" y="60" font-size="26" font-weight="700" fill="#14201a">Sprigbook</text>
  <rect x="400" y="60" width="480" height="52" rx="16" fill="#fff" stroke="#2c6a49" stroke-width="2"/><text x="430" y="93" font-size="20" fill="#14201a">${'fern'.slice(0, Math.max(0, n - 1))}</text>
  ${n > 2 ? '<rect x="400" y="130" width="480" height="230" rx="16" fill="#fff" stroke="#d3dccb"/><rect x="410" y="150" width="460" height="60" rx="10" fill="#dce7d2"/><text x="430" y="188" font-size="20" fill="#14201a">Royal fern</text>' : ''}
  ${[0, 1, 2].map(i => `<rect x="${260 + i * 330}" y="400" width="300" height="240" rx="18" fill="#fff" stroke="#d3dccb"/>`).join('')}<rect x="820" y="520" width="180" height="60" rx="14" fill="#2c6a49"/><text x="860" y="557" font-size="20" fill="#fff">Water now</text></svg>`;
// The pictures of a filmed shot's clip: a sea, so that a picture of the window shows which shots have theirs.
const sea = 'rec-dddddddddddd'; recordings[sea] = { ...recording(5), events: [] };
const seaPicture = n => `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="1280" height="420" fill="#c9b8a6"/><circle cx="${840 - n * 10}" cy="370" r="70" fill="#f3e3c3"/><rect y="400" width="1280" height="320" fill="#5d7480"/>${[0, 1, 2, 3].map(i => `<path d="M0 ${460 + i * 64} q160 -${18 + n * 2} 320 0 t320 0 t320 0 t320 0" fill="none" stroke="#a9bcc4" stroke-width="5"/>`).join('')}</svg>`;
// What the filming job says of its shot, as core/video_filmed.py words it (scripts/test_video_filmed.py).
const FILM_SAYS = { open: 'Shot 02: Higgsfield did not answer, and its list does not show this shot either. It may be paid for, so Kairos does not send it again. Look in your Higgsfield account and say under Render, Jobs whether it went through. It is drawn instead.',
  went: 'Shot 02: You said that it went through. It is drawn instead.', not: 'Shot 02: You said that it didn\'t go through. It is drawn instead.' };
let asking = null;      // the question of a filming that was begun again: the job's own row and the Inbox show the same one
let filmFile = null, jobReads = 0, openShots = null, drawJobs = null, filmPlan = null, drawnAnswer = null, undoPlan = null, takes = [], sources = [{ kind: 'make', id: 'make-sprigbook', name: 'Sprigbook' }, { kind: 'demo', name: 'Kairos' }], runs = [], pressed = 0;
const take = (beat, said, more = {}) => { const b = project.beats.find(x => x.id === beat); return { id: 'take-' + beat, beat_id: beat, title: b.name || b.text, state: said, recording: null, error: null, seconds: 9, source: sources[0], steps: beat === 'four' ? words.slice(0, 2) : words, step: null, picture: false, ...more }; };
const filming = (at, step) => take('three', 'filming', { at, step, left: 20, picture: true });
function clean(p) {        // what core/video_screen.py makes of a saved screen shot
  for (const b of p.beats) if (b.kind === 'screen') {
    const s = b.screen, rec = recordings[s.recording];
    if (!rec) { b.seconds = 4; continue; }
    for (const [k, v] of Object.entries({ in: 0, out: rec.seconds, speed: 1, frame: 'window', cursor: 'small', clicks: true, zoom: 'auto', chapter_line: true })) s[k] ??= v;
    b.seconds = Math.ceil((s.out - s.in) / s.speed * 30 - 1e-6) / 30;
  } else delete b.seconds;
  return p;
}
const saveProject = p => { Object.assign(project, clean(structuredClone(p)), { version: project.version + 1, updated: Date.now() / 1000 }); return project; };
state.studioEditor = { projects: { [id]: project }, host: 'Studio PC', rendering: [], jobs: [], deliveries: {} };
const customTab = { id: 'studio', label: 'Studio', user_tab: false, format: 'folder', view_url: '/tab-files/studio/view.js', style_url: '/tab-files/studio/view.css', icon_svg: '<svg viewBox="0 0 24 24"><path d="M3 6h18v15H3z"/></svg>', visible: true };
const tokens = { '--ds-bg': '#0f1f17', '--ds-surface': '#1b2f25', '--ds-text': '#f5f1e4', '--ds-text-dim': '#b7c2ad', '--ds-accent': '#c75b37', '--ds-accent-2': '#8fae7d', '--ds-on-accent': '#101418', '--ds-font-display': 'Arial, sans-serif', '--ds-font-sans': 'Arial, sans-serif', '--ds-radius-m': '4px' };
let asked = 0;
const endAsking = yes => { Object.assign(asking.job, yes ? { state: 'filming', step: 'filming', progress: { shot: 1, of: 1 } } : { state: 'failed', error: { class: 'provider', detail: 'Shot 02: You said no, so nothing was sent or paid for. It is drawn instead.' } }); asking = null; };
const appPolicy = (() => {
  const python = [path.join(root, '.venv', 'Scripts', 'python.exe'), path.join(root, '.venv', 'bin', 'python')].find(p => fs.existsSync(p));
  return require('node:child_process').spawnSync(python, ['-c', "from core.middleware import content_security_policy; print(content_security_policy('/'))"], { cwd: root, encoding: 'utf8', windowsHide: true }).stdout.trim();
})();
// The one question before filming, in the words of core/video_filmed.py: with its price, without one, and with too little left.
const filmCards = (() => {
  const python = [path.join(root, '.venv', 'Scripts', 'python.exe'), path.join(root, '.venv', 'bin', 'python')].find(p => fs.existsSync(p));
  const code = `import json
from core import app_spend, video_filmed
def cards(price, left):
    one = lambda n, seconds, words: {"shot": f"Shot {n:02d}", "seconds": seconds, "aspect": "16:9", "name": "Long Two", "price": price, "unit": "credits", "left": left, "made": False, "instead": "", "used": {}, "prompt": words}
    return [one(2, 5, "A grey sea at dawn, slow push in"), one(3, 5, "Gulls over a harbour wall, handheld")]
out = {}
for name, price, left, count in (("known", 12, 214, 2), ("one", 12, 214, 1), ("unknown", None, None, 2), ("short", 12, 6, 2)):
    asked = video_filmed.question(cards(price, left)[:count])
    choices = app_spend.CHOICES if name != "short" else [c for c in app_spend.CHOICES if c["behavior"] == "deny"]
    out[name] = {"title": asked["title"], "description": asked["description"], "whole": asked["whole"], "choices": choices, **asked["shown"]}
print(json.dumps(out))`;
  const run = require('node:child_process').spawnSync(python, ['-c', code], { cwd: root, encoding: 'utf8', windowsHide: true, env: { ...process.env, JARVIS_DATA_DIR: path.join(output, 'data') } });
  if (run.status !== 0) throw Error(run.stderr);
  return JSON.parse(run.stdout.trim().split('\n').at(-1));
})();

const json = (res, value, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); };
const svg = (res, body) => { res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Access-Control-Allow-Origin': '*' }); res.end(body); };
async function serve(req, res) {
  const url = new URL(req.url, 'http://localhost'), p = url.pathname, own = `/api/videos/${id}`;
  if (p.startsWith('/api/')) {
    let body = null;
    if (!['GET', 'HEAD'].includes(req.method)) { let raw = ''; for await (const chunk of req) raw += chunk; try { body = raw ? JSON.parse(raw) : {}; } catch { body = { multipart: true }; } writes.push({ path: p, method: req.method, body }); }
    if (p === '/api/system/custom-tabs') return json(res, [customTab]);
    if (p === '/api/tab-studio/features') return json(res, features);
    if (p === '/api/models/choices' && failModels) return json(res, { detail: 'busy' }, 503);
    if (p === '/api/tab-studio/capabilities') return json(res, { connections: [{ id: 'c1', name: 'Test model', model: 'test-model-1', kind: 'claude_cli', tasks: { plan_and_edit: { supported: true }, frame_review: { supported: false } } }] });
    if (p === '/api/tab-studio/looks') return json(res, { default: 'sport', looks: [{ id: 'sport', name: 'Sport' }] });
    if (p === '/api/videos/ffmpeg') return json(res, { found: true });
    if (p === `/api/tab-studio/videos/${id}/resources`) return json(res, { assets: [], renders: filmFile ? [filmFile] : [], jobs: [], thumbnail: null });
    if (p === `${own}/renders/16-9-v1.mp4`) { res.writeHead(200, { 'Content-Type': 'video/mp4' }); return res.end(); }      // the finished file is only listed here, never played
    if (p === `/api/tab-studio/videos/${id}/waveform`) return json(res, { beats: {} });
    if (p === own + '/audio') return json(res, { sounds: {} });
    if (p === own + '/media') return json(res, { media: {} });
    if (p === own + '/shots') return json(res, { aspect: '16:9', shots: {} });
    if (p === own + '/preview-sound') return json(res, { detail: 'No sound here.' }, 409);
    if (p === own + '/render-route') return json(res, { fps: 30, three_d: false, ffmpeg: true, aspect: '16:9', workprint: { width: 960, height: 540, renderer: '2d', renderer_label: '2D', encoder: 'x', encoder_label: 'x' }, master: { width: 1920, height: 1080, renderer: '2d', renderer_label: '2D', encoder: 'x', encoder_label: 'x' }, blender: { stage_shots: false }, notes: [] });
    if (p === own) return json(res, req.method === 'PUT' ? saveProject(body) : project);
    if (p === '/api/tab-studio/tokens/sport') return json(res, { variables: tokens, font_css: '' });
    if (p === '/api/characters') return json(res, { characters: [], pending: [] });
    if (p === `/api/tab-studio/videos/${id}/cuts`) return json(res, filmFile ? { now: project.version, files: { [filmFile]: { cut: project.version, state: 'current', changed: null, name: 'Sprigbook tour 16x9 cut ' + project.version + '.mp4', filmed: [2, 3] } } } : { cuts: [] });
    if (p === own + '/takes' && req.method === 'POST') { pressed++; const beat = body.beat_id; takes = [...takes.filter(t => t.beat_id !== beat), take(beat, 'filming', { at: 0, step: 0, left: 24 })]; return json(res, takes.at(-1)); }
    if (p === own + '/takes') return json(res, { takes, sources, plain: [{ do: 'open' }, { do: 'wait', seconds: 2 }, { do: 'scroll', by: 1 }, { do: 'wait', seconds: 1.5 }] });
    if (p === own + '/takes/use') {
      const next = structuredClone(project);
      for (const t of takes.filter(t => body.takes.includes(t.id))) { const s = next.beats.find(b => b.id === t.beat_id).screen; delete s.in; delete s.out; if (Array.isArray(s.zoom)) delete s.zoom; s.recording = t.recording; }
      takes = takes.filter(t => !body.takes.includes(t.id)); return json(res, saveProject(next));
    }
    const acted = /\/takes\/(take-[a-z]+)\/(\w+)$/.exec(p);
    if (acted) {
      const [, key, what] = acted, t = takes.find(x => x.id === key);
      if (req.method === 'GET') return svg(res, picture(3));
      if (what === 'stop') { t.state = 'stopped'; return json(res, t); }
      takes = takes.filter(x => x !== t);
      if (what === 'dismiss') return json(res, { ok: true });
      const next = structuredClone(project), b = next.beats.find(x => x.id === t.beat_id); delete b.screen; b.kind = 'image'; b.image = 'asset:' + 'a'.repeat(64) + '.jpg'; return json(res, saveProject(next));
    }
    const answered = /^\/api\/permissions\/([^/]+)\/answer$/.exec(p);
    if (answered && asking?.card.id === answered[1]) { endAsking(body.choice === 'once'); return json(res, { ok: true }); }
    if (answered && !takes.some(x => x.request?.id === answered[1])) return json(res, { detail: 'That request is no longer waiting.' }, 404);
    if (answered) { const t = takes.find(x => x.request?.id === answered[1]); Object.assign(t, body.choice === 'reject' ? { state: 'refused', request: null } : { state: 'filming', at: 0, step: 0, left: 24, request: null }); return json(res, { ok: true }); }
    const rec = /\/assets\/recording\/(rec-[0-9a-f]+)(?:\/(\d+)\.jpg)?$/.exec(p);
    if (rec && rec[1] === sea) return rec[2] ? svg(res, seaPicture(Number(rec[2]))) : json(res, recordings[sea]);
    if (rec) return rec[2] ? svg(res, picture(Number(rec[2]))) : recordings[rec[1]] ? json(res, recordings[rec[1]]) : json(res, { detail: 'Not found' }, 404);
    // A film whose shots a model draws: the job, the answer that comes when it ended, and the shot plan it began with.
    if (drawJobs && p === '/api/studio/jobs') jobReads++;
    if (drawJobs && p === '/api/studio/jobs') {
      if (asking) { asking.job.elapsed += 3; if (asking.reads++) asking.job.state = asking.job.step = 'asking'; }      // the price is asked first
      return json(res, { jobs: drawJobs, ...(openShots ? { unanswered: openShots } : {}), ...(asking?.job.state === 'asking' ? { asks: [asking.card] } : {}) });
    }
    if (p === '/api/bot-attention/notifications') return json(res, { rows: [], unread: 0 });
    if (p === '/api/bot-attention/inbox') { const rows = asking?.job.state === 'asking' ? [{ id: 'permission:' + asking.card.id, source_id: 'permission:' + asking.card.id, kind: 'approval', sender: { id: 'kairos', name: 'Kairos' }, subject: asking.card.title, snippet: asking.card.description, body: asking.card.description, at: now, status: 'open', target: null, actions: ['allow', 'deny'], revision: 'r1', questions: [], background: true, bucket: 'needs-you', read: false, done: false }] : []; return json(res, { rows, counts: { 'needs-you': rows.length, news: 0, done: 0 }, count: rows.length, unread_reports: 0 }); }
    if (openShots && p === own + '/filmed/two/answer') { openShots[0].answer = body.went === null ? null : body.went ? 'went' : 'not'; drawJobs[0].error.detail = FILM_SAYS[openShots[0].answer || 'open']; return json(res, { unanswered: openShots }); }
    if (drawJobs && p === own + '/drawn') { for (let n = 0; n < 400 && !drawnAnswer; n++) await pause(50); return json(res, drawnAnswer || { failed: {}, waits: [], version: 0 }); }
    const jobAct = /^\/api\/studio\/jobs\/(\w+)\/(cancel|retry)$/.exec(p), job = drawJobs && jobAct && drawJobs.find(j => j.id === jobAct[1]);
    if (job) {
      if (jobAct[2] === 'retry' && job.kind === 'film') {
        const next = { ...job, id: 'job_again', state: 'queued', step: 'queued', last_verified: null, error: null, elapsed: 0 }; drawJobs.unshift(next);
        asking = { job: next, reads: 0, card: { kind: 'permission', id: 'ask-' + (++asked), tool: 'creative_tools', target: null, arguments: { name: 'generate_video', price: '12 credits' }, expires_at: Date.now() / 1000 + 3600, ...filmCards.one } };
        return json(res, { ...next, costs_provider_call: false });
      }
      if (jobAct[2] === 'retry' && job.kind === 'create') return json(res, { ...job, id: 'job_plan', state: 'queued', draft_id: 'draft-drawn', plan_request_id: 'plan-0001', costs_provider_call: true });
      Object.assign(job, jobAct[2] === 'cancel' ? { state: 'cancelled', eta: null, error: { class: 'cancelled', detail: 'Stopped by the person.' } } : { state: 'drawing', error: null });
      return json(res, { ...job, costs_provider_call: true });
    }
    if (p === '/api/tab-studio/drafts/draft-drawn') return json(res, { id: 'draft-drawn', video_id: id, idea: 'A garden in wax crayon', targets: [{ aspect: '16:9', seconds: 12 }], binding: null, revision: 1 });
    if (filmPlan && p === '/api/tab-studio/drafts/draft-drawn/plans/plan-0001') return json(res, filmPlan);
    if (p === '/api/tab-studio/drafts/draft-drawn/plans/plan-0001') return json(res, { request_id: 'plan-0001', status: 'proposed', base_version: project.version, at: now, kept: [], warnings: [], drawing: { shots: 4, low: 480, high: 840, from: 0 },
      shots: project.beats.map(b => ({ id: b.id, kind: b.kind, text: b.text, seconds: 3 })), beats: project.beats });
    if (p === own + '/plan') return json(res, { status: 'none' });
    if (p === own + '/review') return json(res, { comments: [], runs, since: { changes: [] }, connection: null, dry_run_over: 5 });
    if (p === own + '/agent/ask' && /look the same/.test(body.request)) {
      undoPlan = structuredClone(project.beats); const next = structuredClone(project), change = { two: { kind: 'statement', text: 'What needs water today' }, three: { kind: 'screen', screen: { recording: first } }, four: { kind: 'screen', screen: { recording: second } }, five: { kind: 'list', items: ['Sow in March', 'Plant out in May', 'Pick in July'] } };
      for (const b of next.beats) if (change[b.id]) { for (const k of ['image', 'sub', 'items']) delete b[k]; Object.assign(b, change[b.id]); } saveProject(next);
      runs = [...runs, { id: 'r' + (runs.length + 2), request: body.request, reply: 'Done.', status: 'applied', changes: [{ item: 'beat:two', words: 'x' }], created: 2 }]; return json(res, runs.at(-1));
    }
    if (p === own + '/agent/runs/r2/undo') { const next = structuredClone(project); next.beats = undoPlan; saveProject(next); runs = runs.map(r => r.id === 'r2' ? { ...r, status: 'undone' } : r); return json(res, { run: runs.find(r => r.id === 'r2'), project }); }
    if (p === own + '/agent/ask') { const next = structuredClone(project); next.beats[2].screen.steps[3].target.name = 'Royal fern'; saveProject(next); const run = { id: 'r1', request: body.request, reply: 'The plant is called Royal fern. I corrected the step.', status: 'applied', changes: [{ item: 'beat:three', words: 'x' }], created: Date.now() / 1000 }; runs.push(run); return json(res, run); }
    if (p === '/api/chat/live/events') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ type: 'snapshot', sessions: [] })}\n\n`); return; }
    if (p === '/api/system/tabs') return json(res, [{ slug: 'studio', name: 'Studio', blurb: 'Make and edit videos', enabled: true, kind: 'prebuilt' }]);
    try { return json(res, fixture(url)); } catch (error) { errors.push(`${req.method} ${p}: ${error.message}`); return json(res, { detail: 'Missing fixture: ' + p }, 404); }
  }
  const tabFile = /^\/tab-files\/studio\/(view\.js|view\.css)$/.exec(p), file = tabFile ? path.join(root, 'tabs/studio', tabFile[1]) : path.resolve(root, p === '/' ? 'static/index.html' : '.' + decodeURIComponent(p));
  if (!tabFile && !file.startsWith(path.join(root, 'static') + path.sep)) { res.writeHead(404); res.end(); return; }
  if (p === '/') res.setHeader('Content-Security-Policy', appPolicy);
  try {
    const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.jpg': 'image/jpeg', '.png': 'image/png' }[path.extname(file)];
    res.setHeader('Content-Type', type || 'application/octet-stream'); res.end(fs.readFileSync(file));
  } catch { res.writeHead(404); res.end(); }
}
async function acquireLock() {
  if (process.env.JARVIS_ELECTRON_LOCK_HELD) return;
  slotBase = slots.lockBase(); let waiting = [];
  for (let n = 0; n < 120; n++) { waiting = []; heldSlot = slots.tryTakeOne({ base: slotBase, suite: 'studio-screen-checks', waiting }); if (heldSlot) return; await pause(1000); }
  throw Error('Every Electron test slot is taken: ' + waiting.join('; '));
}
function cleanup() { if (win && !win.isDestroyed()) win.destroy(); server?.close(); if (heldSlot) { slots.releaseSlot(slotBase, heldSlot); heldSlot = null; } }

app.setPath('userData', path.join(output, 'profile'));
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.whenReady().then(async () => {
  try {
    await acquireLock(); fs.mkdirSync(output, { recursive: true });
    server = http.createServer((req, res) => { serve(req, res).catch(error => { errors.push(error.stack); json(res, { detail: error.message }, 500); }); });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    session.defaultSession.webRequest.onBeforeRequest((details, cb) => { const allow = details.url.startsWith(base + '/') || /^(data|blob):|^about:blank$/.test(details.url); if (!allow) outside.push(details.url); cb({ cancel: !allow }); });
    win = new BrowserWindow({ width: 1440, height: 900, show: false, useContentSize: true, webPreferences: { offscreen: true, contextIsolation: true, nodeIntegration: false } });
    const js = code => win.webContents.executeJavaScript(code);
    win.webContents.on('console-message', (...args) => { const e = args[0], level = e.level ?? args[1], message = e.message ?? args[2]; if (level === 'error' || level === 3) console.error('renderer: ' + message); });
    const wait = async (expression, what = expression) => { for (let n = 0; n < 200; n++) { if (await js(expression)) return; await pause(50); } await shoot('timed-out'); throw Error('Timed out: ' + what); };
    const shoot = async name => { await pause(350); fs.writeFileSync(path.join(output, name + '.png'), (await win.webContents.capturePage()).toPNG()); };
    const text = selector => js(`(document.querySelector(${JSON.stringify(selector)})?.textContent || '').replace(/\\s+/g, ' ').trim()`), all = selector => js(`[...document.querySelectorAll(${JSON.stringify(selector)})].map(n => n.textContent.replace(/\\s+/g, ' ').trim())`);
    const has = selector => js(`!!document.querySelector(${JSON.stringify(selector)})`);
    const press = async (words, within = '.stv') => { assert.equal(await js(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(within + ' button')})].find(n => (n.textContent.trim() === ${JSON.stringify(words)} || n.getAttribute('aria-label') === ${JSON.stringify(words)}) && n.offsetParent && !n.disabled); b?.click(); return !!b; })()`), true, `the button ${words}`); await pause(60); };
    const layer = '.stv-screen-layer', foot = '.stv-side .stv-foot button', settle = () => wait("document.querySelector('.stv-status, .ste-status')?.textContent === 'Saved'", 'saved');
    const show = async (next, state) => { takes = next; await wait(`document.querySelector('${layer}')?.dataset.state === ${JSON.stringify(state)}`, 'the state ' + state); };
    const look = mode => js(`import('/static/js/appearance.js').then(m => { m.updateAppearance({ mode: ${JSON.stringify(mode)} }); return true; })`);
    // A typed value is read whole: its words, measured as drawn, fit between its edges.
    const whole = async () => assert.deepEqual(await js(`[...document.querySelectorAll('.stv-side .stv-value')].filter(n => { const pen = document.createElement('canvas').getContext('2d'), c = getComputedStyle(n), r = n.getBoundingClientRect(), side = document.querySelector('.stv-side').getBoundingClientRect(); pen.font = c.font; return pen.measureText(n.value || n.textContent).width > n.clientWidth - parseFloat(c.paddingLeft) - parseFloat(c.paddingRight) + .5 || r.height > 27 || r.right > side.right - 8; }).map(n => n.outerHTML)`), []);
    const inOrder = (list, want) => { let at = -1; for (const w of want) { const next = list.findIndex((x, i) => i > at && x === w); assert.ok(next > at, `${w} in ${list}`); at = next; } };

    await win.loadURL(base + '/#/studio/' + id); await look('night'); await js("document.getElementById('onboarding-overlay')?.classList.add('hidden')");
    await wait("!!document.querySelector('.stv-shell .ste-clip') && !!document.querySelector('.studio-stage canvas')");
    const reopen = async () => { clean(project); await win.loadURL('about:blank'); await win.loadURL(base + '/#/studio/' + id); await wait("!!document.querySelector('.stv-shell .ste-clip') && !!document.querySelector('.studio-stage canvas')"); await js("document.querySelectorAll('.ste-clip')[2].click()"); if (project.beats[2].kind === 'screen') await wait(`!!document.querySelector('${layer}')?.dataset.state`); };
    // The model button: connections that could not be read are not "none", and pressing it reads them again (it does not open the guide).
    await wait("/could not|try again/i.test(document.querySelector('.stv-prompt')?.textContent || '')", 'the model button says it could not read');
    failModels = false; await js("document.querySelector('.stv-prompt .stv-model, .stv-prompt .stv-model-pick button').click()");
    await wait("[...document.querySelectorAll('button, [role=menuitem], [role=option]')].some(b => b.textContent.trim() === 'Try again')"); await shoot('models-unread');
    await js("[...document.querySelectorAll('button, [role=menuitem], [role=option]')].find(b => b.textContent.trim() === 'Try again').click()");
    await wait("!/could not|try again/i.test(document.querySelector('.stv-prompt').textContent)", 'the models were read again');

    // Nothing recorded yet.
    await js("document.querySelectorAll('.ste-clip')[2].click()"); await wait(`document.querySelector('${layer}')?.dataset.state === 'empty'`);
    assert.equal(await text(layer), 'Nothing recorded yet'); assert.match(await text('.stv-side .stv-row'), /^Kind ?Screen$/);
    const shotColour = n => js(`document.querySelectorAll('.ste-clip')[${n}].style.getPropertyValue('--shot')`);
    await wait("[...document.querySelectorAll('.ste-clip')].every(c => c.style.getPropertyValue('--shot'))", 'every shot is coloured'); await pause(600);
    const neutral = 'var(--stv-lane)';
    const inkOf = n => js(`(() => { const c = document.querySelectorAll('.ste-clip')[${n}], p = document.createElement('i'); p.style.color = 'var(--text)'; c.parentElement.append(p); const want = getComputedStyle(p).color; p.remove(); return [getComputedStyle(c).color, getComputedStyle(c.querySelector('.ste-clip-label')).color].every(x => x === want); })()`);
    assert.deepEqual([await shotColour(2), await shotColour(3)], [neutral, neutral], 'a Screen shot without a recording has the plain tone of the timeline');
    for (const n of [0, 1, 4, 5]) assert.match(await shotColour(n), /^rgb/, 'the others have the colour of their picture');
    assert.deepEqual(await all('.stv-side [role=radiogroup] [role=radio]'), ['Sprigbook, from this chat', 'Kairos, with sample data', 'A file']);
    assert.deepEqual(await all('.stv-steps li'), words.map(w => w.words)); assert.deepEqual(await all(foot), ['Record']);
    assert.equal(await has('.ste-clip[data-index="2"] .ste-clip-no svg'), true, 'a screen shot has its mark, not a number'); assert.deepEqual(await all('.ste-head.ste-screenlane'), ['Screen']);
    assert.equal(await inkOf(2), true, 'its words have the page\'s ink'); await shoot('empty');
    await look('default'); await pause(300); assert.equal(await inkOf(2), true, 'on Parchment too'); await shoot('empty-parchment'); await look('night'); await pause(300);
    await press('Kairos, with sample data'); await settle(); assert.deepEqual(project.beats[2].screen, { source: { kind: 'demo' } }, 'another app needs other steps'); assert.deepEqual(await all('.stv-steps li'), ['Open it', 'Wait 2 seconds', 'Scroll down', 'Wait 1.5 seconds'], 'what Record does by itself');
    await js("document.activeElement?.blur()"); await press('Undo'); await settle(); assert.equal(project.beats[2].screen.steps.length, 5);

    // The person's own press records at once.
    await press('Record', '.stv-side'); await wait(`document.querySelector('${layer}').dataset.state === 'going'`); assert.equal(pressed, 1);
    await show([filming(4, 3)], 'going'); await wait("document.querySelector('.stv-figures')?.textContent === '0:04 of 0:09'");
    assert.equal(await text(layer), 'Recording · 0:04'); assert.equal(await text('.stv-left'), 'About 20 seconds left'); assert.equal(await js("document.querySelector('[role=progressbar]').getAttribute('aria-valuenow')"), '44');
    assert.deepEqual(await js("[...document.querySelectorAll('.stv-steps li')].map(n => n.dataset.at)"), ['done', 'done', 'done', 'now', 'todo']); assert.deepEqual(await all(foot), ['Stop']); await shoot('going');
    await press('Stop'); await wait(`document.querySelector('${layer}').dataset.state === 'empty'`); assert.deepEqual(takes, [], 'a stop leaves the shot as it was');

    // A new recording: looked at in its shot, used by a press.
    await show([take('three', 'new', { recording: first, step: 4 })], 'review'); await wait("document.querySelectorAll('.ste-zoom-piece').length > 0", 'its zooms on the lane');
    assert.equal(await text(layer), 'New recording'); assert.equal(await text('.stv-figures'), '0:09 · new'); assert.deepEqual(await all(foot), ['Use this', 'Record again']); assert.equal(project.beats[2].screen.recording, undefined, 'not in the film yet');
    await wait("document.querySelector('.ste-playhead').getAttribute('aria-valuemax') > 25", 'the preview has its length'); await shoot('review');
    await press('Use this'); await wait(`document.querySelector('${layer}').dataset.state === 'done'`); assert.equal(project.beats[2].screen.recording, first);

    // In the film: the zooms by themselves, the look, and the timeline's lane.
    await wait("document.querySelectorAll('.stv-zoom-row').length > 0"); const rows = await all('.stv-zoom-row'); assert.match(rows[0], /^Search ?0:01 ?[12]\.\d×$/);
    inOrder(await all('.stv-side .stv-row-label'), ['Kind', 'Recording', 'From, to', 'Speed', 'Frame', 'Cursor', 'Clicks', 'Chapter line']); inOrder(await all(foot), ['Look and fix']); assert.equal(await js("(() => { const f = document.querySelector('.stv-side .stv-foot').getBoundingClientRect(), b = document.querySelector('.stv-side .stv-body').getBoundingClientRect(); return f.bottom <= b.bottom + 1; })()"), true, 'the foot is in sight');
    await whole();
    assert.equal(await js("document.querySelectorAll('.ste-click-dot').length"), 3); assert.equal(await js("document.querySelectorAll('.ste-zoom-piece').length"), rows.length); assert.equal(await text(layer), '');
    await shoot('done');
    await press('Full'); await settle(); assert.equal(project.beats[2].screen.frame, 'full'); await press('Window'); await press('Clicks'); await settle(); assert.deepEqual([project.beats[2].screen.frame, project.beats[2].screen.clicks], ['window', false]); await press('Clicks');
    const type = (label, value) => js(`(() => { const n = document.querySelector('[aria-label="${label}"]'); n.focus(); n.value = ${JSON.stringify(value)}; n.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await type('To', '0:08'); await settle(); assert.deepEqual([project.beats[2].screen.out, project.beats[2].seconds], [8, 8]); await type('To', 'soon'); await pause(200); assert.equal(await js("document.querySelector('[aria-label=\"To\"]').value"), '0:08', 'words are not a time'); await type('To', '99'); await settle(); assert.equal(project.beats[2].screen.out, 9, 'never past its end');
    // A menu that is open when the autosave lands stays open; the panel is drawn anew when it closes.
    await js("document.activeElement?.blur()"); await press('Clicks'); await js("document.querySelector('[aria-label^=\"Speed\"]').click()"); await settle(); await pause(300); assert.equal(await has('.stv-side .stu-menu'), true, 'the save leaves the menu open'); await js("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))"); assert.equal(await has('.stv-side .stu-menu'), false); await press('Clicks'); await settle();
    await js("document.querySelector('[aria-label^=\"Speed\"]').click()"); await press('2×'); await settle(); assert.deepEqual([project.beats[2].screen.speed, project.beats[2].seconds], [2, 4.5]);
    await js("document.querySelector('[aria-label^=\"Speed\"]').click()"); await press('1×'); await settle();

    // One zoom: from the lane, to another part, closer, later, and drawn on the picture. This film has two shapes; the wide one is on show.
    const own = () => project.beats[2].screen.zoom['16:9'];
    await js("document.querySelector('.ste-zoom-piece').click()"); await wait(`document.querySelector('${layer}').dataset.state === 'zoom'`);
    assert.match(await text('.stv-zoom-tag'), /^Search · /); assert.equal(await js("document.querySelector('.ste-zoom-piece').getAttribute('aria-pressed')"), 'true'); assert.deepEqual(await all('[aria-label="Zoom to"] [role=radio]'), ['Search', 'First plant', 'Water now', 'Draw a part']); assert.deepEqual(await all(foot), ['Remove zoom']);
    assert.deepEqual(await all('[aria-label="Zoom to"] [aria-checked=true]'), ['Search'], 'an automatic zoom goes to the part it is named after'); assert.equal(project.beats[2].screen.zoom, 'auto', 'looking changes nothing'); await whole(); await shoot('zoom');
    await press('Water now', '.stv-side'); await settle(); assert.equal(own()[0].to, 'Water now'); assert.equal(project.beats[2].screen.zoom['9:16'], 'auto', 'the tall version keeps choosing for itself'); assert.match(await text('.stv-zoom-tag'), /^Water now/);
    await js("(() => { const n = document.querySelector('[aria-label=\"Close\"]'); n.value = 1.5; n.dispatchEvent(new Event('input', { bubbles: true })); })()"); await settle(); assert.equal(own()[0].scale, 1.5); assert.match(await text('.stv-zoom-tag'), /1\.5×$/);
    await type('Stays', '0.9 s'); await settle(); { const z = own()[0]; assert.ok(Math.abs(z.until - z.at - .9) < .002); }
    const debug = win.webContents.debugger; debug.attach('1.3'); const mouse = (type, x, y) => debug.sendCommand('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
    const drag = async (a, b) => { await mouse('mousePressed', ...a); for (let i = 1; i <= 5; i++) { await debug.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a[0] + (b[0] - a[0]) * i / 5, y: a[1] + (b[1] - a[1]) * i / 5, button: 'left', buttons: 1 }); await pause(20); } await mouse('mouseReleased', ...b); await pause(150); };
    const box = selector => js(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })()`);
    { const [x, y, w, h] = await box('.stv-zoom-corner[data-corner=nw]'), [ox, oy, ow, oh] = await box('.stv-zoom-box'); await drag([x + w / 2, y + h / 2], [ox + ow * .12, oy + oh * .12]); await settle(); assert.ok(own()[0].scale > 1.7, 'a corner drawn in goes closer'); }
    await press('Draw a part'); { const [x, y, w, h] = await box(layer); await drag([x + w * .2, y + h * .2], [x + w * .75, y + h * .65]); await settle(); assert.equal(own()[0].to.length, 4, 'a drawn part'); assert.match(await text('.stv-zoom-tag'), /^A part/); }
    await shoot('zoom-drawn'); const before = own().length; await press('Remove zoom'); await settle(); assert.equal(own().length, before - 1); assert.equal(await js(`document.querySelector('${layer}').dataset.state`), 'done');
    await press('None'); await settle(); assert.equal(own(), 'none'); assert.equal(await js("document.querySelectorAll('.ste-zoom-piece').length"), 0); await press('Own'); await settle(); assert.ok(Array.isArray(own())); await press('Auto'); await settle();

    // Stopped at a step: Kairos corrects it and it records again; or the last picture is used.
    const failed = () => take('three', 'failed', { at: 5, step: 3, picture: true, error: 'First plant was not on the page.' });
    await show([failed()], 'failed'); assert.equal(await text(layer), 'Stopped at step 4First plant was not on the page.'); assert.equal(await text('.stv-figures'), 'Stopped at 0:05'); assert.equal(await text('.stv-step-note'), 'Not found'); assert.deepEqual(await all(foot), ['Fix and record', 'Use a picture']); await shoot('failed');
    const pressedBefore = pressed; await press('Fix and record'); await wait(`document.querySelector('${layer}').dataset.state === 'going'`); assert.equal(pressed, pressedBefore + 1);
    assert.match(writes.find(w => w.path.endsWith('/agent/ask')).body.request, /^Correct the steps of this recording.*Stopped at step 4\. First plant was not on the page\.$/); assert.equal(project.beats[2].screen.steps[3].target.name, 'Royal fern');

    // Kairos asks, over the prompt bar; no and yes. First for a shot that has a recording: it stays, whatever is answered.
    const asking = () => take('three', 'asking', { request: { id: 'req-1', choices: [{ id: 'once' }, { id: 'reject' }] }, seconds: 9 });
    takes = [asking()]; await wait("!document.querySelector('.stv-screen-ask').hidden"); assert.equal(await text('.stv-screen-ask'), 'Record Sprigbook?“Find any plant”, 9 seconds. Offline. Types “fern”.StepsDon’t recordRecord');
    assert.equal(await js("document.querySelector('.stv-screen-ask').nextElementSibling === document.querySelector('.stv-prompt')"), true); await shoot('ask'); await press('Steps'); assert.equal(await js("document.querySelectorAll('.stv-screen-ask li').length"), 5);
    assert.equal(await text(layer), '', 'the film keeps its recording'); await press('Don’t record'); await wait(`document.querySelector('${layer}').dataset.state === 'done'`); assert.equal(await js("document.querySelector('.stv-screen-ask').hidden"), true);
    { const saved = project.beats[2].screen.recording; delete project.beats[2].screen.recording; await reopen(); takes = [asking()]; await wait("!document.querySelector('.stv-screen-ask').hidden"); assert.equal(await text(layer), 'Nothing recorded yet'); await shoot('ask-first'); await press('Don’t record'); project.beats[2].screen.recording = saved; }
    await wait(`document.querySelector('${layer}').dataset.state === 'off'`); assert.deepEqual(writes.at(-1).body, { choice: 'reject' }); assert.equal(await text(layer), 'Not recordedYou said no to this recording.'); assert.deepEqual(await all(foot), ['Use a picture', 'Ask me again']); assert.equal(await js("document.querySelector('.stv-screen-ask').hidden"), true); await shoot('off');
    await press('Ask me again'); await wait(`document.querySelector('${layer}').dataset.state === 'empty'`); await reopen();
    takes = [asking()]; await wait("!document.querySelector('.stv-screen-ask').hidden"); await press('Record', '.stv-screen-ask'); await wait(`document.querySelector('${layer}').dataset.state === 'going'`); assert.deepEqual(writes.at(-1).body, { choice: 'once' });

    // The video's chat.
    runs = [{ id: 'r9', request: 'Show how you find a plant, in the app itself.', reply: 'Two shots will show the app moving: Find any plant, and Water on time.', status: 'answered', changes: [], created: 1 }];
    takes = [asking()]; await js("[...document.querySelectorAll('.stv-section')].find(b => b.textContent.trim() === 'Chat').click()"); await wait("!!document.querySelector('.stv-chat-ask')"); assert.equal(await js("document.querySelectorAll('.stv-chat-ask li').length"), 5); await shoot('chat-ask');
    takes = [filming(4, 3), take('four', 'waiting')]; await wait("!!document.querySelector('.stv-going-card')"); assert.equal(await text('.stv-going-line'), 'Recording, 1 of 2About 20 seconds left'); await shoot('chat-going');
    takes = [take('three', 'new', { recording: first }), take('four', 'new', { recording: second, seconds: 8 })]; await wait("document.querySelectorAll('.stv-takes .stv-shot-card').length === 2"); assert.equal(await text('[data-recording] .stv-reply'), 'Both are recorded.'); await wait("[...document.querySelectorAll('.stv-takes img')].length === 2"); await shoot('chat-done');
    takes = [failed(), take('four', 'new', { recording: second, seconds: 8 })]; await wait("document.querySelector('.stv-takes')?.textContent.includes('Stopped at step 4')"); assert.equal(await text('[data-recording] .stv-reply'), 'Shot 03: stopped at step 4. First plant was not on the page. Shot 04 is recorded.'); await shoot('chat-failed');
    takes = [take('three', 'new', { recording: first }), take('four', 'new', { recording: second, seconds: 8 })]; await wait("[...document.querySelectorAll('.stv button')].some(b => b.textContent === 'Use both')"); await press('Use both'); await wait("!document.querySelector('[data-recording]')"); assert.deepEqual([project.beats[2].screen.recording, project.beats[3].screen.recording], [first, second]);

    // The shot plan: its kinds, the stretch that looks the same, what Kairos changed, and Undo.
    const pictured = 'data:image/svg+xml;utf8,' + encodeURIComponent(picture(4)), split = (key, name, direction, text = name) => shot(key, 'split', text, 2.5, { name, direction, sub: direction, image: pictured });
    const screened = structuredClone(project.beats), planned = [shot('one', 'title', 'Sprigbook', 2.5, { sub: 'Your garden, planned', name: 'Sprigbook', direction: 'The name on a plain card.', say: 'This is Sprigbook.' }), split('two', 'Today', 'What needs water.'), split('three', 'Find any plant', 'Type a few letters.'),
      split('four', 'Water on time', 'One press.'), split('five', 'The year ahead', 'Sow, plant, pick.'), split('six', 'Desk and pocket', 'The same plant on both.'), shot('seven', 'end', 'See you in the garden', 2.5, { sub: 'sprigbook.example', name: 'See you in the garden', direction: 'The link on a plain card.' })];
    const section = async name => { await js(`[...document.querySelectorAll('.stv-section')].find(b => b.textContent.trim() === ${JSON.stringify(name)}).click()`); await pause(200); }, rowsNow = () => all('.stv-plan-kind'), marked = () => js("[...document.querySelectorAll('.stv-plan-row')].filter(n => n.classList.contains('marked')).map(n => Number(n.dataset.index) + 1)");
    const pick = index => js(`document.querySelectorAll('.stv-plan-row')[${index}].click()`), fits = () => js("[...document.querySelectorAll('.stv-notice, .stv-notice button, .stv-plan-kind, .stv-kind, .stv-tile, .stv-side')].filter(n => n.offsetParent && n.scrollWidth > n.clientWidth + 1).map(n => n.className + ' ' + n.textContent.slice(0, 40))");
    const drawn = () => wait("[...document.querySelectorAll('.stv-plan-frame, .stv-tile .stv-frame, .stv-side-frame')].every(n => n.style.backgroundImage || n.closest(':disabled'))", 'the little pictures');
    takes = []; runs = []; project.beats = planned; project.chapters = [{ id: 'c1', title: 'Start', start: 'one' }, { id: 'c2', title: 'Plants', start: 'three' }]; await reopen(); await section('Shot plan'); await pick(2);
    assert.deepEqual(await rowsNow(), ['Title', 'Split', 'Split', 'Split', 'Split', 'Split', 'End']); assert.deepEqual(await marked(), [2, 3, 4, 5, 6]);
    assert.equal(await text('.stv-notice .stv-ask-words'), 'Shots 02 to 06 look the sameWords left, picture right, five times.'); assert.deepEqual(await all('.stv-notice button'), ['Keep', 'Ask Kairos to vary them']); assert.deepEqual(await fits(), []); await drawn(); await shoot('same');
    // Its kind, from the grid: with the mouse and with the keys.
    await press('Kind: Split'); assert.deepEqual(await all('.stv-kinds [role=menuitemradio]'), ['Screen', 'Title', 'Statement', 'List', 'Number', 'Quote', 'Image', 'Split', 'Logo', 'Film', 'Stage', 'World', 'Scene', 'Blocks', 'Story', 'End']);
    assert.equal(await js("document.activeElement.dataset.kind"), 'split', 'the kind it is has the focus'); assert.equal(await js("(() => { const m = document.querySelector('.stv-kinds').getBoundingClientRect(), s = document.querySelector('.stv-side').getBoundingClientRect(); return m.left >= s.left - 1 && m.right <= s.right + 1 && m.bottom <= innerHeight && Math.round(m.width) === 278; })()"), true); assert.deepEqual(await fits(), []); await shoot('kinds');
    const key = name => js(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(name)}, bubbles: true, cancelable: true }))`);
    await key('ArrowUp'); assert.equal(await js("document.activeElement.dataset.kind"), 'list'); await key('Escape'); assert.equal(await has('.stv-kinds'), false); assert.equal(await js("document.activeElement.getAttribute('aria-label')"), 'Kind: Split'); assert.equal(project.beats[2].kind, 'split');
    // Keep puts it away for this film, also after opening it again.
    await press('Keep them as they are'); assert.equal(await has('.stv-notice'), false); assert.deepEqual(await marked(), []); await reopen(); await section('Shot plan'); assert.equal(await has('.stv-notice'), false, 'kept'); await js("Object.keys(localStorage).filter(k => k.startsWith('kairos:studio-same')).forEach(k => localStorage.removeItem(k))"); await reopen(); await section('Shot plan'); await pick(2);
    await press('Ask Kairos to vary them'); await wait("/shots changed/.test(document.querySelector('.stv-notice')?.textContent || '')", 'what changed');
    { const asked = writes.filter(w => w.path.endsWith('/agent/ask')).at(-1).body; assert.deepEqual(asked.selection.beats, ['two', 'three', 'four', 'five', 'six']); assert.match(asked.request, /^Shots 02 to 06 look the same: words left, picture right, five times\. /); }
    assert.equal(await text('.stv-notice .stv-ask-words'), 'Four shots changed'); assert.deepEqual(await rowsNow(), ['Title', 'Split → Statement', 'Split → Screen', 'Split → Screen', 'Split → List', 'Split', 'End']); assert.deepEqual(await marked(), [2, 3, 4, 5]); assert.deepEqual(await fits(), []);
    await pick(2); await wait("document.querySelectorAll('.stv-side .stv-row-label').length > 2"); inOrder(await all('.stv-side .stv-row-label'), ['Kind', 'Recording', 'Zoom', 'Chapter line']); assert.equal(await has('.stv-side .stv-side-frame'), true); await drawn(); await shoot('varied');
    await press('Undo what Kairos changed'); await wait("/look the same/.test(document.querySelector('.stv-notice')?.textContent || '')", 'the plan as it was'); assert.equal(project.beats[2].kind, 'split');
    await press('Ask Kairos to vary them'); await wait("/shots changed/.test(document.querySelector('.stv-notice')?.textContent || '')"); await press('Keep', '.stv-notice'); assert.equal(await has('.stv-notice'), false); assert.deepEqual(await marked(), []);

    // How it opens and how it ends: offers; the plain card is what a card is without one.
    const tiles = () => js("[...document.querySelectorAll('.stv-tile')].map(n => [n.lastElementChild.textContent, n.getAttribute('aria-checked') === 'true', n.disabled])"), tile = async style => { await js(`document.querySelector('.stv-tile[data-style="${style}"]').click()`); await settle(); };
    await section('Timeline'); await js("document.querySelectorAll('.ste-clip')[0].click()"); await wait("document.querySelectorAll('.stv-tile').length === 4 && !document.querySelector('.stv-tile[data-style=close]').disabled", 'the ways to open');
    assert.deepEqual(await tiles(), [['Close in', false, false], ['In layers', false, false], ['Through the name', false, false], ['Plain card', true, false]]); assert.equal(await js("document.querySelectorAll('.ste-chapter-dot').length"), 2); assert.equal(await has('.ste-lane.ste-chapters'), false);
    await tile('close'); assert.deepEqual(project.beats[0].show, { style: 'close', recordings: [first] }); assert.deepEqual(await fits(), []); await drawn(); await shoot('opening');
    assert.ok(await js("(() => { const s = document.querySelector('.stv-more-tools > summary'), more = s.closest('details'), c = getComputedStyle(s); return !more.open && c.borderTopStyle === 'solid' && s.getBoundingClientRect().width < 90; })()"), 'closed, More is a button and not a heading');
    await js("document.querySelector('.ste-transport [title^=\"Go to the start\"], .stv [aria-label^=\"Go to the start\"]').click()"); assert.ok(await js("document.querySelector('.ste-playhead-head').getBoundingClientRect().right <= document.querySelector('.ste-tick-label').getBoundingClientRect().left"), 'at the start the playhead leaves 0:00 readable');
    await tile('layers'); await drawn(); await shoot('opening-layers'); await tile('plain'); assert.equal(project.beats[0].show, undefined);
    await js("(() => { const n = document.querySelector('[aria-label=Line]'); n.focus(); n.value = 'A garden you can plan'; n.dispatchEvent(new Event('input', { bubbles: true })); })()"); await settle(); assert.equal(project.beats[0].sub, 'A garden you can plan');
    await js("document.querySelectorAll('.ste-clip')[6].click()"); await wait("document.querySelector('.stv-tiles')?.getAttribute('aria-label') === 'How it ends'"); assert.deepEqual(await tiles(), [['Every scene', false, false], ['Desk and phone', false, true], ['One press', false, false], ['Plain card', true, false]]);
    assert.match(await js("document.querySelector('.stv-tile[data-style=two]').title"), /phone/); project.beats[5] = shot('six', 'screen', 'In your pocket', 1, { screen: { recording: third, view: 'phone' } }); await reopen(); await section('Timeline');
    await js("document.querySelectorAll('.ste-clip')[6].click()"); await wait("document.querySelector('.stv-tile[data-style=two]')?.disabled === false", 'a phone recording gives Desk and phone'); await tile('two'); assert.deepEqual(project.beats[6].show, { style: 'two', recordings: [first, third] }); await drawn(); await shoot('ending-two');
    await tile('scenes'); assert.deepEqual(project.beats[6].show.recordings, [first, second, third]); await tile('press'); await drawn(); await shoot('ending'); assert.ok(await js("Number(document.querySelector('.stv').textContent.match(/Frame (\\d+), shot 7/)?.[1]) > 1200"), 'the preview goes to the moment the ending shows');
    await look('default'); await pause(300); await shoot('ending-parchment'); await section('Shot plan'); project.beats = planned; await reopen(); await section('Shot plan'); await pick(2); await drawn(); await shoot('same-parchment'); await press('Kind: Split'); await shoot('kinds-parchment'); await key('Escape');
    for (const [name, w, h] of [['side', 1000, 900], ['narrow', 760, 900], ['phone', 390, 844]]) {
      win.setContentSize(w, h); await pause(500); assert.equal(await js("document.documentElement.scrollWidth <= innerWidth + 2 && [...document.querySelectorAll('.stv')].every(n => n.scrollWidth <= n.clientWidth + 2)"), true, name + ': the plan has no sideways scroll'); assert.deepEqual(await fits(), [], name); await shoot('same-' + name);
      await js("document.querySelector('[aria-label=\"Kind: Split\"]').scrollIntoView({ block: 'center' })"); await press('Kind: Split'); await pause(200); assert.equal(await js("(() => { const m = document.querySelector('.stv-kinds').getBoundingClientRect(); return m.left >= 0 && m.right <= innerWidth && m.bottom <= innerHeight + 1 && m.top >= 0; })()"), true, name + ': the grid is whole'); await shoot('kinds-' + name); await key('Escape');
    }
    win.setContentSize(1440, 900); await look('night'); delete project.chapters; project.beats = screened; await reopen();

    // The other look and a narrow window; nothing is cut off.
    await js("[...document.querySelectorAll('.stv-section')].find(b => b.textContent.trim() === 'Timeline').click()"); await js("document.querySelectorAll('.ste-clip')[2].click()");
    await look('default'); await pause(300); await shoot('done-parchment'); await js("document.querySelector('.ste-zoom-piece').click()"); await wait(`document.querySelector('${layer}').dataset.state === 'zoom'`); await shoot('zoom-parchment');
    await press('Back to the shot'); await show([failed()], 'failed'); await shoot('failed-parchment'); takes = [asking()]; await wait("!document.querySelector('.stv-screen-ask').hidden"); await shoot('ask-parchment');
    for (const [name, w, h] of [['side', 1000, 900], ['narrow', 760, 900], ['phone', 390, 844]]) {
      win.setContentSize(w, h); await pause(500); assert.equal(await js("document.documentElement.scrollWidth <= innerWidth + 2 && [...document.querySelectorAll('.stv')].every(n => n.scrollWidth <= n.clientWidth + 2)"), true, name + ': no sideways scroll'); await shoot('ask-' + name);
      assert.deepEqual(await js("(() => { const lane = document.querySelector('.ste-screenlane:not(.ste-head)').getBoundingClientRect(); return [...document.querySelectorAll('.ste-zoom-piece')].filter(n => { const r = n.getBoundingClientRect(); return r.bottom > lane.bottom || r.top < lane.top; }).length; })()"), 0, name + ': the zooms stay in their lane');
      takes = []; await wait(`document.querySelector('${layer}').dataset.state === 'done'`); await shoot('done-' + name); await js("document.querySelector('.stv-side').scrollIntoView()"); await shoot('done-' + name + '-side'); assert.equal(await js("[...document.querySelectorAll('.stv-switch')].every(n => Math.round(n.getBoundingClientRect().height) === 20)"), true, name + ': a switch stays a switch'); await js("document.querySelector('.stv').scrollTop = 0"); takes = [asking()]; await wait("!document.querySelector('.stv-screen-ask').hidden");
    }
    win.setContentSize(1440, 900); await look('night');
    // A model draws this film's shots: how long is said before, which one it is at while it does, and Cancel leaves what is there.
    const inked = (key, text, made) => shot(key, 'drawn', text, 1.5, { drawn: { seconds: 3, ...(made ? { page: 'page-1', made: { '16:9': made } } : {}) } });
    project.beats = [inked('one', 'A seed', first), inked('two', 'A leaf'), inked('three', 'A flower'), inked('four', 'A garden')]; delete project.chapters;
    drawJobs = [{ id: 'job_draw', kind: 'draw', project_id: id, mode: '', aspect: '', state: 'drawing', step: 'drawing', last_verified: 'queued', error: null, progress: { shot: 2, of: 4 }, elapsed: 185, eta: { shots: 3, low: 360, high: 660, from: 0 } },
      { id: 'job_make', kind: 'create', project_id: 'draft-drawn', mode: '', aspect: '', state: 'failed', step: 'planning', last_verified: 'planning', error: { class: 'provider', detail: 'The model could not be reached.' }, elapsed: 9, eta: null }];
    await reopen(); await section('Timeline'); await wait("/Shot 2 of 4/.test(document.querySelector('.stv').textContent)", 'which shot it is at'); await js("[...document.querySelectorAll('[role=tab]')].find(b => b.textContent.trim() === 'Render').click()");
    await wait("document.querySelector('[data-job=job_draw]')", 'the job list'); const drawRow = () => js("document.querySelector('[data-job=job_draw]').innerText.replace(/\\s+/g, ' ')");
    assert.match(await drawRow(), /Drawn shots Drawing the shots .*6 to 11 min left Shot 2 of 4 Cancel/); await shoot('drawing');
    await press('Cancel', '[data-job=job_draw]'); await wait("document.querySelector('[data-job=job_draw]').dataset.state === 'cancelled'", 'stopped'); drawnAnswer = { failed: {}, waits: ['two', 'three', 'four'], version: 0 };
    await wait("/Shots 2, 3 and 4 still wait to be drawn/.test(document.querySelector('.stv').textContent)", 'what waits'); assert.equal(await js("/is drawing/.test(document.querySelector('.stv').textContent)"), false, 'a stopped film never says that it still draws');
    assert.match(await drawRow(), /Cancelled .*Retry/); assert.deepEqual(await fits(), []); await shoot('drawing-stopped'); await look('default'); await pause(300); await shoot('drawing-stopped-parchment');
    // A shot an AI camera filmed got no answer, and Retry did not find it: only then the person is asked, and an answer can be undone.
    drawJobs.unshift({ id: 'job_film', kind: 'film', project_id: id, mode: '', aspect: '', state: 'failed', step: 'filming', last_verified: 'asking', elapsed: 72, eta: null,
      error: { class: 'provider', detail: 'Shot 02: Higgsfield did not answer, and its list does not show this shot yet. It may be paid for, so Kairos does not send it again. Retry looks once more. It is drawn instead.' } });
    const again = async () => { for (const name of ['Shot', 'Render']) { await js(`[...document.querySelectorAll('[role=tab]')].find(b => b.textContent.trim() === '${name}').click()`); await pause(300); } await wait("document.querySelector('[data-job=job_film]')", 'the filming'); };
    await again(); assert.equal(await js("!!document.querySelector('.stv-film-ask')"), false, 'before Retry looked nothing is asked');
    openShots = [{ beat: 'two', shot: 'Shot 02', service: 'Higgsfield', url: 'https://higgsfield.ai/', words: 'A grey sea at dawn, slow push in', model: 'Long Two', seconds: 5, aspect: '16:9', price: { amount: 12, unit: 'credits' }, at: Date.now() / 1000 - 900, looked: 'none', answer: null }];
    drawJobs[0].error.detail = FILM_SAYS.open; const jobSays = () => js("document.querySelector('[data-job=job_film] .stv-job-last').textContent");
    assert.equal(await js("document.querySelector('.ste-sound-note').textContent"), 'No sound in the preview: No sound here.', 'words, no number');
    // The list is read again by itself, and one that did not change leaves the focus on its button.
    await wait("document.querySelector('[data-job=job_film] .stv-film-ask')", 'the question'); await js("document.querySelector('[data-act=film-not]').focus(), true");
    const readsBefore = jobReads; for (let n = 0; n < 200 && jobReads < readsBefore + 2; n++) await pause(50); assert.ok(jobReads >= readsBefore + 2, 'read again'); await pause(300);
    assert.equal(await js("document.activeElement?.dataset?.act"), 'film-not', 'the focus stays'); const askedRow = () => js("document.querySelector('[data-job=job_film] .stv-film-ask').innerText.replace(/\\s+/g, ' ')");
    assert.match(await askedRow(), /^Shot 02 No answer Higgsfield doesn’t show it either\. Did it go through\? A grey sea at dawn, slow push in 5 seconds, 16:9 · Long Two · 12 credits · asked .+ Look in Higgsfield It didn’t go through It went through$/);
    const sides = () => js("(() => { const top = a => Math.round(document.querySelector(`[data-act=${a}]`).getBoundingClientRect().top); return [top('look-film') < top('film-not'), top('film-not') === top('film-went')]; })()");
    assert.deepEqual([await sides(), await fits(), await js("getComputedStyle(document.querySelector('.stv-film-ask')).padding")], [[true, true], [], '10px']); const seeJob = () => js("document.querySelector('[data-job=job_film]').scrollIntoView({ block: 'center' }), true");
    await seeJob(); await shoot('film-asked-parchment'); await look('night'); await pause(300); await seeJob(); await shoot('film-asked');
    for (const [went, act, words] of [[false, 'film-not', /Not made You said that it didn’t go through\. Retry asks for it again, with the price\. Undo$/], [true, 'film-went', /Went through You said that it went through\. Retry looks for it .* It is not sent or paid for again\. Undo$/]]) {
      await js(`document.querySelector('[data-act=${act}]').click()`); await wait("document.querySelector('[data-act=film-undo]')", 'the answer is kept'); assert.match(await askedRow(), words);
      await wait(`!/say under Render/.test(document.querySelector('[data-job=job_film] .stv-job-last').textContent)`, 'the job no longer asks'); assert.equal(await jobSays(), FILM_SAYS[went ? 'went' : 'not']);
      await seeJob(); await shoot(act); await look('default'); await pause(300); await seeJob(); await shoot(act + '-parchment'); await look('night'); await pause(200);
      assert.equal(writes.filter(w => w.path.endsWith('/filmed/two/answer')).at(-1).body.went, went); await js("document.querySelector('[data-act=film-undo]').click()"); await wait("document.querySelector('[data-act=film-went]')", 'Undo asks again');
      await wait(`/say under Render/.test(document.querySelector('[data-job=job_film] .stv-job-last').textContent)`, 'the job asks again'); assert.equal(await jobSays(), FILM_SAYS.open);
    }
    // Kairos cannot look in the account it was sent with: then it does not say that Retry will.
    openShots[0].looked = 'cannot'; await wait("/can’t look in the account/.test(document.querySelector('.stv-film-ask').textContent)", 'the other question');
    await js("document.querySelector('[data-act=film-went]').click()"); await wait("document.querySelector('[data-act=film-undo]')", 'the answer is kept');
    assert.match(await askedRow(), /Went through You said that it went through\. The clip is in Higgsfield, not in this film\. It is not sent or paid for again\. Undo$/);
    await seeJob(); await shoot('film-went-cannot'); await look('default'); await pause(300); await seeJob(); await shoot('film-went-cannot-parchment'); await look('night'); await pause(200);
    assert.equal(writes.filter(w => /job_film/.test(w.path)).length, 0, 'an answer films nothing'); openShots = null; drawJobs.shift(); await look('default');
    // -- a filmed shot from the plan to the film, and each way it can end --
    const film = (state, more = {}) => { drawJobs = [{ id: 'job_film', kind: 'film', project_id: id, mode: '', aspect: '', state, step: state, last_verified: 'queued', error: null, elapsed: 8, eta: null, ...more }, ...drawJobs.filter(j => j.kind !== 'film')]; };
    const sent = { prompt: 'A grey sea at dawn, slow push in' }, got = { ...sent, clip: 'clip-0123456789ab', by: { service: 'Higgsfield', model: 'Long Two' } };
    const camera = (key, text, filmed, made) => shot(key, 'drawn', text, 2.5, { drawn: { seconds: 5, filmed, ...(made ? { made: { '16:9': made } } : {}) } });
    const films = (two, three) => { project.beats = [shot('one', 'title', 'The harbour', 2), two, three, shot('four', 'end', 'See you there', 2)]; project.version++; };
    const under = () => js("[...document.querySelectorAll('.stv *')].filter(n => !n.childElementCount && /is drawing|still wait|could not be drawn|filmed/i.test(n.textContent) && n.getClientRects().length).map(n => n.textContent.replace(/\\s+/g, ' ').trim())");
    const pages = async (name, words) => {        // the shot itself, the plan's rows, and Render's job list, in both looks where a person reads most
      await reopen(); await section('Timeline'); await js("document.querySelectorAll('.ste-clip')[1].click()"); await pause(700); const told = await under(); console.log(name, 'timeline', JSON.stringify(told)); assert.ok(!told.some(t => /drawn|is drawing/.test(t)), 'nor under the preview'); if (/asking|filming/.test(name)) assert.ok(told.some(t => /^Shots 2 and 3 wait to be filmed by AI\./.test(t))); await shoot('filmed-' + name);
      await section('Shot plan'); await pick(1); await pause(400); const kinds = await all('.stv-plan-kind'); console.log(name, 'plan', JSON.stringify(kinds)); assert.ok(!kinds.some(k => /Drawn by Kairos/.test(k)), 'a filmed shot is never called drawn'); await shoot('filmed-' + name + '-plan'); await section('Timeline');
      await js("[...document.querySelectorAll('[role=tab]')].find(b => b.textContent.trim() === 'Render').click()"); await wait("document.querySelector('[data-job=job_film]')", 'the filming job'); await seeJob();
      const said = await js("document.querySelector('[data-job=job_film]').innerText.replace(/\\s+/g, ' ')"); console.log(name, 'job', said); assert.match(said, words); assert.deepEqual(await fits(), []); await shoot('filmed-' + name + '-job');
    };
    takes = []; await look('night'); drawnAnswer = { failed: {}, waits: ['two', 'three'], version: 0 };
    films(camera('two', '', sent), camera('three', 'Over the wall', sent)); film('asking'); await pages('asking', /^Filmed shots Needs you .*Answer the question in the chat or in the Inbox\. Cancel$/);
    film('filming', { progress: { shot: 1, of: 2 }, elapsed: 95 }); await pages('filming', /^Filmed shots Filming the shots .*Shot 1 of 2 Cancel$/);
    films(camera('two', '', got, sea), camera('three', 'Over the wall', got, sea)); drawnAnswer = { failed: {}, waits: [], version: 0 };
    film('ready', { last_verified: 'filming', elapsed: 214 }); await pages('ready', /^Filmed shots Done /); await look('default'); await pause(300); await shoot('filmed-ready-job-parchment'); await section('Shot plan'); await shoot('filmed-ready-plan-parchment'); await look('night');
    filmFile = '16-9-v1.mp4'; await pages('file', /^Filmed shots Done /); await js("document.querySelector('.stv-render-queue').scrollIntoView({ block: 'center' })"); assert.match(await text('[data-filmed]'), /^Shots 02, 03 were filmed by AI\. The file itself carries no mark\.$/); await shoot('filmed-file-row'); await look('default'); await pause(300); await shoot('filmed-file-row-parchment'); await look('night'); filmFile = null;
    // One of the two did not come: it shows its words, or it is drawn, and the job says what is paid for.
    films(camera('two', '', got, sea), shot('three', 'statement', 'Over the wall', 2.5));
    film('failed', { last_verified: 'asking', elapsed: 1830, error: { class: 'provider', detail: 'Shot 03: It is paid for and still at Higgsfield. Retry brings it in and pays nothing again. It shows its words instead.' } }); await pages('late', /still at Higgsfield\. Retry brings it in/);
    film('cancelled', { last_verified: 'asking', elapsed: 40, error: { class: 'cancelled', detail: 'Stopped: nothing more is sent. Already sent and paid for: Shot 02 (12 credits). Retry brings in what was made.' } }); await pages('stopped', /Already sent and paid for: Shot 02 \(12 credits\)/);
    // Retry asks again: the question comes up in the job's own row, with its price, and is the same one as in the Inbox.
    const askedJob = "[data-job=job_again]", inbox = async name => { await js("import('/static/js/botsAttentionHost.js').then(m => { if (!m.attentionHost()) m.mountAttentionHost(); m.openAttention('inbox'); return true; })"); await wait("/All caught up|Film one shot/.test(document.querySelector('#content')?.innerText || '')", 'the Inbox'); await pause(300);
      const rows = await js("document.querySelector('#content').innerText.replace(/\\s+/g, ' ')"); await shoot('asked-inbox-' + asked + '-' + name); return rows; };
    const backToRow = async () => { await reopen(); await section('Timeline'); await js("[...document.querySelectorAll('[role=tab]')].find(b => b.textContent.trim() === 'Render').click()"); await wait(`document.querySelector('${askedJob}')`, 'the filming'); };
    for (const [mode, way] of [['night', 'yes'], ['default', 'no'], ['night', 'inbox']]) {
      await look(mode); drawJobs = drawJobs.filter(j => j.id !== 'job_again'); await again(); await wait("!document.querySelector('[data-job=job_again]')", 'the old filming alone');
      await press('Retry', '[data-job=job_film]'); await wait(`document.querySelector('${askedJob} .stv-asked')`, 'the question in the row');
      const answers = () => js(`[...document.querySelectorAll('${askedJob} [data-choice]')].map(b => [b.textContent, b.disabled])`);
      assert.deepEqual(await answers(), [['Deny', true], ['Allow', true]], 'the same two answers, and none takes the press that brought them up'); await wait(`!document.querySelector('${askedJob} [data-choice]').disabled`, 'then they do');
      const row = await js(`document.querySelector('${askedJob}').innerText.replace(/\\s+/g, ' ')`); console.log(way, 'row', row);
      assert.match(row, /^Filmed shots Needs you .*Higgsfield 1 video, 5 seconds, 16:9 “A grey sea at dawn, slow push in” Shot 02: .*Your yes is for this shot only, each sent once\. .*12 credits 202 left after this Full request Show all Answer before .*Deny Allow Cancel$/); assert.doesNotMatch(row, /in the chat or in the Inbox/);
      assert.deepEqual(await js(`(() => { const card = document.querySelector('${askedJob} .stv-asked'), at = card.getBoundingClientRect(); return [document.activeElement === card, at.top >= 0 && at.bottom <= innerHeight, document.querySelectorAll('.permission-dialog[open]').length]; })()`), [true, true, 0], 'in view, held, and no second card over the page');
      assert.deepEqual(await fits(), []); assert.equal(await js(`[...document.querySelectorAll('${askedJob} .permission-app > *')].every(n => n.scrollWidth <= n.clientWidth + 1)`), true, 'the app is named in full'); await shoot('asked-' + way);
      await js(`document.querySelector('${askedJob} .permission-args summary').click()`); const reads = jobReads, was = await js(`document.querySelector('${askedJob} .stv-job-facts').textContent`);
      for (let n = 0; n < 200 && jobReads < reads + 2; n++) await pause(50); await pause(200);
      assert.deepEqual([await js(`document.querySelector('${askedJob} .permission-args').open`), await js(`document.querySelector('${askedJob} .stv-job-facts').textContent`) !== was], [true, true], 'what is unfolded stays while the time goes on');
      assert.match(await inbox('open'), /Film one shot with your Higgsfield account \(12 credits\)/); await backToRow(); await wait(`document.querySelector('${askedJob} [data-choice]')?.disabled === false`, 'it stands there still'); const sentBefore = writes.filter(w => w.path.startsWith('/api/permissions/')).length;
      if (way === 'inbox') endAsking(false); else await press(way === 'yes' ? 'Allow' : 'Deny', askedJob);
      await wait(`!document.querySelector('${askedJob} .stv-asked')`, 'the question is gone from the row'); await shoot('asked-' + way + '-after'); assert.doesNotMatch(await inbox('gone'), /Film one shot/); await backToRow();
      assert.deepEqual(writes.filter(w => w.path.startsWith('/api/permissions/')).slice(sentBefore).map(w => [w.path, w.body.choice]), way === 'inbox' ? [] : [['/api/permissions/ask-' + asked + '/answer', way === 'yes' ? 'once' : 'reject']]);
      const after = await js(`document.querySelector('${askedJob}').innerText.replace(/\\s+/g, ' ')`); console.log(way, 'after', after);
      assert.match(after, way === 'yes' ? /Filming the shots .*Shot 1 of 1/ : /Failed .*Shot 02: You said no, so nothing was sent or paid for\. It is drawn instead\./);
    }
    drawJobs = drawJobs.filter(j => j.id !== 'job_again');
    // The card with its price, as the chat shows it.
    for (const mode of ['night', 'default']) { await look(mode); for (const [name, card] of Object.entries(filmCards)) {
      await js(`import('/static/js/permissionPrompt.js').then(m => { m.showPermissionPrompt(${JSON.stringify({ kind: 'approval', id: 'film-' + name, tool: 'video_film_shot', target: null, arguments: {}, expires_at: Date.now() / 1000 + 600, ...card })}); return true; })`);
      await wait("document.querySelector('.permission-dialog[open]')", 'the question'); await pause(400); console.log(name, 'card', (await text('.permission-dialog[open]')).slice(0, 700)); await shoot(`filmed-card-${name}${mode === 'night' ? '' : '-parchment'}`);
      await js(`import('/static/js/permissionPrompt.js').then(m => { m.dismissPermissionPrompt('film-${name}'); return true; })`); await pause(200);
    } }
    // The plan that offers it: what costs credits is said before Use this plan.
    await look('night'); drawJobs = drawJobs.filter(j => j.kind !== 'film'); project.beats = [shot('one', 'title', 'The harbour', 2), camera('two', '', sent), inked('three', 'Over the wall'), shot('four', 'end', 'See you there', 2)]; project.version++; await reopen(); await section('Timeline'); await js("[...document.querySelectorAll('[role=tab]')].find(b => b.textContent.trim() === 'Render').click()"); await wait("document.querySelector('[data-job=job_make]')", 'the job list');
    filmPlan = { request_id: 'plan-0001', status: 'proposed', base_version: project.version, at: now, kept: [], drawing: { shots: 1, low: 120, high: 210, from: 0 },
      warnings: ['Shot 02 would be filmed by AI with your Higgsfield account, which costs credits. After you use this plan, Kairos asks once with the price; if you say no, it is drawn instead.'],
      shots: project.beats.map(b => ({ id: b.id, kind: b.id === 'two' ? 'filmed' : b.kind, text: b.text, takeaway: b.id === 'two' ? 'The sea before anyone is up' : '', seconds: 3 })), beats: project.beats };
    await press('Retry', '[data-job=job_make]'); await wait("/costs credits/.test(document.querySelector('.stu-shots')?.textContent || '')", 'the offer'); console.log('plan', await all('.stu-callout')); { const keep = await js("[...document.querySelectorAll('.stu-keep')].map(b => { const walk = document.createTreeWalker(b, NodeFilter.SHOW_TEXT), box = b.getBoundingClientRect(), words = []; for (let n; (n = walk.nextNode());) if (n.data.trim()) { const r = document.createRange(); r.selectNodeContents(n); words.push(r.getClientRects().length); } return { words, wide: Math.round(box.width), high: Math.round(box.height), icon: Math.round((b.querySelector('svg')?.getBoundingClientRect().top || box.top) - box.top) }; })"); console.log('keep', JSON.stringify(keep)); assert.ok(keep.length && keep.every(b => b.words.length === 1 && b.words[0] === 1 && b.high <= 48), 'Keep stands on one line'); } await shoot('filmed-offered'); await js("document.querySelector('[data-shot=two]').scrollIntoView({ block: 'center' })"); await shoot('filmed-offered-card'); await look('default'); await pause(300); await shoot('filmed-offered-parchment');
    win.setContentSize(390, 844); await pause(500); await js("document.querySelector('[data-shot=two]').scrollIntoView({ block: 'center' })"); await shoot('filmed-offered-phone'); win.setContentSize(1440, 900);
    filmPlan = null; drawJobs = [{ id: 'job_draw', kind: 'draw', project_id: id, mode: '', aspect: '', state: 'cancelled', step: 'drawing', last_verified: 'queued', error: null, elapsed: 185, eta: null }, drawJobs.find(j => j.id === 'job_make') || { id: 'job_make', kind: 'create' }]; Object.assign(drawJobs[1], { state: 'failed', error: { class: 'provider', detail: 'The model could not be reached.' }, step: 'planning', last_verified: 'planning', elapsed: 9, eta: null, mode: '', aspect: '', project_id: 'draft-drawn' });
    drawnAnswer = { failed: {}, waits: ['two', 'three', 'four'], version: 0 }; project.beats = [inked('one', 'A seed', first), inked('two', 'A leaf'), inked('three', 'A flower'), inked('four', 'A garden')]; project.version++; await reopen(); await section('Timeline'); await js("[...document.querySelectorAll('[role=tab]')].find(b => b.textContent.trim() === 'Render').click()"); await wait("document.querySelector('[data-job=job_make]')", 'the job list');
    await press('Retry', '[data-job=job_make]'); await wait("document.querySelector('[data-draw-time]')", 'the shot plan'); assert.match(await js("document.querySelector('[data-draw-time]').textContent"), /Drawing them.*About 8 to 14 min for 4 shots/);
    assert.equal(await js("/Then Kairos draws the shots; you can work elsewhere meanwhile\\. Measured with Claude, not yet on this computer\\./.test(document.body.textContent)"), true); await shoot('plan-time-parchment'); await look('night'); await pause(300); await shoot('plan-time');
    for (const [name, w, h] of [['side', 1000, 900], ['phone', 390, 844]]) { win.setContentSize(w, h); await pause(500); assert.equal(await js("document.documentElement.scrollWidth <= innerWidth + 2"), true, name + ': the plan fits'); await js("document.querySelector('[data-draw-time]').scrollIntoView({ block: 'center' })"); await shoot('plan-time-' + name); }
    assert.deepEqual(errors, []); assert.deepEqual(outside, []);
    console.log('studio screen checks passed: ' + output); cleanup(); exitAfterFlush(0);
  } catch (error) { console.error(error); console.error('server:', [...new Set(errors)].slice(0, 12)); console.error('pictures: ' + output); cleanup(); exitAfterFlush(1); }
});
