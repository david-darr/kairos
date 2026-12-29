// The Node half of scripts/bench_call_live.py: the page's side of one whole call. The end of speech (SpeechSegments), the
// rolling transcript, Smart Turn's client and the event reader are the page's own files; the audio is fed at the speed it
// would be spoken. usage: node bench_call_live.mjs <config.json>  -> one JSON document
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const cfg = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const load = (file, prefix = '') => import('data:text/javascript;base64,' + Buffer.from(prefix + fs.readFileSync(path.join(root, file), 'utf8').replace(/^import .*;\r?\n/gm, '')).toString('base64'));
const { SpeechSegments } = await load('static/js/speechSegments.js');
const { createPartialTranscriber } = await load('static/js/partialTranscript.js');
const { createTurnEndpoint } = await load('static/js/turnEndpoint.js');
const { readEvents } = await load('static/js/callTransport.js', 'const api=()=>{};\n');
const realFetch = globalThis.fetch;
globalThis.fetch = (url, options) => realFetch(String(url).startsWith('/') ? cfg.base + url : url, options);

const RATE = 16000, BLOCK = 160, LEAD_MS = 25;   // the speaker schedules audio about 25 ms ahead (callVoice.js)
const now = () => performance.now(), sleep = ms => new Promise(resolve => setTimeout(resolve, Math.max(0, ms)));
const errors = [];
async function json(url, method = 'GET', body) {
  const response = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  if (!response.ok) throw new Error(`${url} ${response.status} ${(await response.text()).slice(0, 200)}`);
  return response.json();
}
function readWav(file) {
  const bytes = fs.readFileSync(file), at = bytes.indexOf('data') + 8, out = new Float32Array((bytes.length - at) >> 1);
  for (let i = 0; i < out.length; i++) out[i] = bytes.readInt16LE(at + i * 2) / 32768;
  return out;
}
function encodeWav(samples) {
  const out = Buffer.alloc(44 + samples.length * 2);
  out.write('RIFF', 0); out.writeUInt32LE(36 + samples.length * 2, 4); out.write('WAVEfmt ', 8); out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22); out.writeUInt32LE(RATE, 24); out.writeUInt32LE(RATE * 2, 28); out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34);
  out.write('data', 36); out.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32767))), 44 + i * 2);
  return out;
}
async function upload(url, wav, signal) {
  const form = new FormData(); form.append('audio', new Blob([wav], { type: 'audio/wav' }), 'speech.wav');
  form.append('model', cfg.stt); form.append('backend', cfg.backend);
  const response = await fetch(url, { method: 'POST', body: form, signal });
  if (!response.ok) { const problem = new Error(`${url} ${response.status}`); problem.status = response.status; throw problem; }
  return response.json();
}

await json('/bench/start', 'POST');
let started = now();
const call = await json('/api/agent-calls', 'POST', { ...cfg.start, model: cfg.model });
await json(`/api/agent-calls/${call.id}/prepare`, 'POST');
const prepare_ms = Math.round(now() - started); started = now();
const ready = await json('/api/speech/prepare', 'POST', { model: cfg.stt, backend: cfg.backend });
const speech_prepare_ms = Math.round(now() - started);
// What the page keeps open beside the turns: the push channel and the look every two seconds.
const beside = new AbortController();
readEvents(`/api/agent-calls/${call.id}/watch`, {}, beside.signal, () => {}).catch(() => {});
const looking = setInterval(() => json(`/api/agent-calls/${call.id}`).catch(() => {}), 2000);
const partials = createPartialTranscriber({ send: (wav, signal) => upload('/api/speech/partial', wav, signal), encode: encodeWav });
if (ready.engine !== 'cuda') partials.disable('cpu');
const endpoint = createTurnEndpoint({ encode: encodeWav, post: async (wav, signal) => {
  const form = new FormData(); form.append('audio', new Blob([wav]), 'turn.wav');
  const response = await fetch('/api/speech/turn', { method: 'POST', body: form, signal }); if (!response.ok) throw new Error('turn'); return response.json(); } });
if (!cfg.smart) endpoint.turnOff();

async function turn(spec, index) {
  const pcm = readWav(spec.wav), out = { turn: index + 1, text: spec.text, heard: '', pieces: 0 };
  let speaking = false, waiting = 0, spokenEnd = 0, asked = false, finish; const over = new Promise(resolve => { finish = resolve; });
  const said = [], since = () => Math.round(now() - spokenEnd);
  async function answer() {
    asked = true; out.heard = said.join(' ').trim(); out.words = since();
    let sounding = null;
    const sound = async text => {
      out.first_piece = since();
      await readEvents('/api/agent-calls/speak', { text, model: 'default', voice: 'default' }, undefined, item => {
        if (item.error) errors.push(item.error);
        if (item.audio && out.first_sound == null) out.first_sound = since() + LEAD_MS;
      });
    };
    let text = '';
    try {
      await readEvents(`/api/agent-calls/${call.id}/turn`, { text: out.heard || '(nothing)', request_id: 'bench-' + index, ...(cfg.planned ? { speech_plan: true } : {}) }, undefined, event => {
        if (event.type === 'error') errors.push(event.message);
        if (event.type === 'text') { if (event.first_output_ms != null) out.server_first ??= event.first_output_ms; out.first_text ??= since(); text += event.delta; }
        if (event.type === 'speech') sounding ??= sound(event.text);
        else if (!cfg.planned && /[.!?](\s|$)/.test(text)) sounding ??= sound(text);
        if (event.type === 'done') out.reply_done = since();
      });
      if (text.trim()) sounding ??= sound(text);
      await sounding;
    } catch (problem) { errors.push(String(problem.message || problem)); }
    out.reply = text; finish();
  }
  const settle = () => { if (!speaking && !waiting && !asked && said.join('').trim()) answer(); };
  const segments = new SpeechSegments({ rate: RATE, silenceMs: 700, chunkMs: 1000,
    onPause: (id, part) => endpoint.ask(part).then(verdict => { if (verdict) segments.answer(id, verdict.complete); else if (endpoint.off) segments.smartTurn(false); }),
    onStart: () => { speaking = true; partials.begin(); }, onChunk: chunk => { if (speaking) partials.push(chunk); },
    onSegment: async segment => {
      speaking = false; const session = partials.take(); if (!segment.length) { session?.cancel(); return; }
      waiting++; out.pieces++; out.endpoint = since(); const began = now();
      try {
        const rolled = session ? await session.finalize(segment, async wav => (await upload('/api/speech/transcribe', wav)).text) : null;
        said.push((rolled ? rolled.text : (await upload('/api/speech/transcribe', encodeWav(segment))).text).trim());
      } catch (problem) { errors.push(String(problem.message || problem)); }
      out.stt_ms = Math.round(now() - began); waiting--; settle();
    } });
  if (cfg.smart && !endpoint.off) segments.smartTurn(true);
  const start = now(); spokenEnd = start + spec.end / 16;   // where the last sound falls on this clock
  for (let at = 0; at < pcm.length && !asked; at += BLOCK) {
    const wait = start + (at + BLOCK) / 16 - now(); await (wait > 1 ? sleep(wait) : new Promise(resolve => setImmediate(resolve)));
    segments.push(pcm.subarray(at, at + BLOCK));
  }
  let late; await Promise.race([over, new Promise(resolve => { late = setTimeout(() => { errors.push(`turn ${index + 1}: no reply`); resolve(); }, 95000); })]); clearTimeout(late);
  return out;
}

const turns = [];
for (const [index, spec] of cfg.turns.entries()) { turns.push(await turn(spec, index)); await sleep(cfg.think_ms); }
beside.abort(); clearInterval(looking);
started = now();
await json(`/api/agent-calls/${call.id}/end`, 'POST');
let lines_ms = null, summary_ms = null, seen = null;
while (now() - started < 120000 && summary_ms == null) {
  seen = await json(`/bench/lines/${call.id}`); if (seen.card && seen.details.some(key => /lines|transcript/.test(key)) && lines_ms == null) lines_ms = Math.round(now() - started);
  const record = await json(`/api/agent-calls/${call.id}`); if (record.summary_state === 'saved') summary_ms = Math.round(now() - started);
  else if (record.summary_state === 'failed') { errors.push('summary failed: ' + record.summary_error); break; }
  await sleep(50);
}
process.stdout.write(JSON.stringify({ engine: ready.engine, prepare_ms, speech_prepare_ms, turns, lines_ms, summary_ms, seen, errors }));
process.exit(0);
