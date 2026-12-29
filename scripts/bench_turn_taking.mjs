// The Node half of scripts/bench_turn_taking.py: the page's own microphone code (callAudioProcessor.js with speechSegments.js)
// and its own judgement of the words (bargeConfirm.js) over made-up sound. Time is counted in samples, so a busy computer
// changes nothing here; recognition and Smart Turn are asked over HTTP and cost a fixed time.
// usage: node bench_turn_taking.mjs <config.json>  -> one JSON row per line
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), cfg = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
// The page's files as they are, beside each other as real modules.
const pages = path.join(cfg.clips, 'page'); fs.mkdirSync(pages, { recursive: true }); fs.writeFileSync(path.join(pages, 'package.json'), '{"type":"module"}');
for (const file of ['speechSegments.js', 'callAudioProcessor.js', 'backchannel.js', 'bargeConfirm.js', 'turnEndpoint.js']) fs.copyFileSync(path.join(root, 'static/js', file), path.join(pages, file));
const load = file => import(pathToFileURL(path.join(pages, file)).href);
const RATE = 16000, BLOCK = 128, ms = n => Math.round(n / 16);
let Processor;
globalThis.sampleRate = RATE; globalThis.AudioWorkletProcessor = class { constructor() { this.port = { postMessage: data => this.said(data), onmessage: null }; } said() {} };
globalThis.registerProcessor = (_name, made) => { Processor = made; };
await load('callAudioProcessor.js');
const { BARGE_CALL } = await load('speechSegments.js');
const { bargeVerdict } = await load('bargeConfirm.js');
const { endsInQuestion } = await load('backchannel.js');
const { leavesOpen, OPEN_WAIT_MS } = await load('turnEndpoint.js');

const wavs = new Map();
function wav(file) {
  if (!wavs.has(file)) { const b = fs.readFileSync(path.join(cfg.clips, file)), at = b.indexOf('data') + 8, out = new Float32Array((b.length - at) >> 1); for (let i = 0; i < out.length; i++) out[i] = b.readInt16LE(at + i * 2) / 32768; wavs.set(file, out); }
  return wavs.get(file);
}
// The level is that of the voiced part, as a person's loudness is felt, not of the pauses in it.
function level(x) { const parts = []; for (let i = 0; i + 320 <= x.length; i += 320) { let s = 0; for (let j = i; j < i + 320; j++) s += x[j] * x[j]; parts.push(Math.sqrt(s / 320)); } parts.sort((a, b) => b - a); const top = parts.slice(0, Math.max(1, parts.length >> 1)); return top.reduce((a, b) => a + b, 0) / top.length || 1; }
const at = (x, want) => { const k = want / level(x); return x.map(v => Math.max(-1, Math.min(1, v * k))); };
let seed = 1; const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 1073741824 - 1; };
function encode(pcm) { const out = Buffer.alloc(44 + pcm.length * 2); out.write('RIFF', 0); out.writeUInt32LE(36 + pcm.length * 2, 4); out.write('WAVEfmt ', 8); out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22); out.writeUInt32LE(RATE, 24); out.writeUInt32LE(RATE * 2, 28); out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34); out.write('data', 36); out.writeUInt32LE(pcm.length * 2, 40); for (let i = 0; i < pcm.length; i++) out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(pcm[i] * 32767))), 44 + i * 2); return out; }
const ask = async (what, pcm) => (await fetch(cfg.base + what, { method: 'POST', body: encode(pcm) })).json();

// Kairos speaks `voice` (sentences with their ends); the person makes `sound` at `from`. The voice stops when the page would stop it.
async function over({ voice, leak, sound, loud, room, from = 2000 }) {
  const person = sound ? at(wav(sound), loud) : new Float32Array(0), rise = (cfg.rise || 0) * 16; for (let i = 0; i < Math.min(rise, person.length); i++) person[i] *= i / rise;   // a soft start
  const reply = at(wav(voice.file), leak || 1), queue = [], out = { ducks: 0, held: 0, heard: [] };
  const p = new Processor(); let n = 0, played = 0, playing = false, quietFrom = 0, silent = 0, pending = null, stopped = null;
  const tell = data => p.port.onmessage({ data }), later = (delay, run) => queue.push([n + delay * 16, run]);
  const said = () => voice.sentences.filter(s => s.from * 16 < played).map(s => s.text);
  p.said = data => {
    if (data.type === 'barge_duck') { out.ducks++; if (n < begin) out.own = (out.own || 0) + 1; if (n >= begin) out.first ??= ms(n - begin); playing = false; }
    if (data.type === 'barge_clear' && !pending) playing = true;
    if (data.type === 'barge_in' && !pending) {
      const heard = said(); if (n >= begin) out.first ??= ms(n - begin); playing = false; out.held++; pending = { heard, asked: endsInQuestion(heard) };
    }
    if (data.type === 'barge_short' && !pending) { const heard = said(), pcm = data.pcm; later(cfg.hear_ms, async () => {
      const { text } = await ask('/hear', pcm), verdict = bargeVerdict(text, { asked: endsInQuestion(heard), spoken: heard, names: ['Kip', 'Kairos'], short: true });
      out.heard.push([text, verdict, 'short']); if (verdict === 'turn') stopped = ms(n); else if (verdict !== 'nod') tell({ type: 'barge_harder', sure: verdict === 'echo' });
    }); }
    if (data.type === 'segment' && pending) { const barge = pending, pcm = data.pcm; later(cfg.hear_ms, async () => {
      const { text } = pcm.length ? await ask('/hear', pcm) : { text: '' }, verdict = pcm.length ? bargeVerdict(text, { ...barge, spoken: barge.heard, names: ['Kip', 'Kairos'] }) : 'noise';
      out.heard.push([text, verdict]); pending = null;
      if (verdict === 'turn') stopped = ms(n); else { if (verdict !== 'nod') tell({ type: 'barge_harder', sure: verdict === 'echo' }); playing = true; tell({ type: 'barge', value: false }); tell({ type: 'barge', value: true, resume: true }); }
    }); }
  };
  tell({ type: 'enabled', value: true }); tell({ type: 'mode', value: 'automatic' }); tell({ type: 'barge_tune', value: { ...BARGE_CALL, ...(cfg.tune || {}) } });
  const start = 1000 * 16, begin = start + from * 16, end = begin + person.length + 4500 * 16;
  for (; n < end && stopped == null; n += BLOCK) {
    while (queue.length && queue[0][0] <= n) await queue.shift()[1]();
    if (n >= start && n < start + BLOCK) { playing = true; tell({ type: 'barge', value: true }); }
    // What was already sent to the speaker is heard for a moment longer after a pause.
    if (playing) quietFrom = n + 60 * 16; else if (n >= begin) silent += BLOCK;
    const block = new Float32Array(BLOCK), sounding = n < quietFrom;
    for (let i = 0; i < BLOCK; i++) { block[i] = random() * room * 1.7; if (sounding && leak) block[i] += reply[(played + i) % reply.length]; const k = n + i - begin; if (k >= 0 && k < person.length) block[i] += person[k]; }
    if (playing) played += BLOCK;
    p.process([[block]]);
  }
  while (stopped == null && queue.length) await queue.shift()[1]();
  return { ...out, stopped: stopped == null ? null : stopped - ms(begin), silent: ms(silent) };
}

// The person speaks, pauses to think, and goes on. When is each turn taken as finished?
async function pause({ parts, gap, loud, room, smart }) {
  const quiet = length => new Float32Array(length * 16), sounds = [quiet(800)]; let last = 0;
  parts.forEach((file, i) => { if (i) sounds.push(quiet(gap)); sounds.push(at(wav(file), loud)); });
  const length = sounds.reduce((a, b) => a + b.length, 0); last = length; sounds.push(quiet(4000));
  const pcm = new Float32Array(length + 4000 * 16); let to = 0; for (const s of sounds) { pcm.set(s, to); to += s.length; }
  for (let i = 0; i < pcm.length; i++) pcm[i] += random() * room * 1.7;
  // The clips are cut at their last sound, so the end is exact.
  const p = new Processor(), queue = [], ends = []; let n = 0; const tell = data => p.port.onmessage({ data });
  // A turn is over when its words are known and the page would send them; speech that starts before that joins it.
  let waiting = null;
  p.said = data => { if (data.type === 'speech_start') waiting = null; if (data.type === 'segment' && data.pcm.length) { const spoken = n - data.timing.endpoint_ms * 16; queue.push([n + cfg.hear_ms * 16, async () => { if (p.segmenter.active) return; const open = !cfg.plain && leavesOpen((await ask('/hear', data.pcm)).text); waiting = open ? spoken + OPEN_WAIT_MS * 16 : n; }]); queue.sort((a, b) => a[0] - b[0]); } if (data.type === 'pause') queue.push([n + cfg.turn_ms * 16, async () => tell({ type: 'verdict', id: data.id, complete: (await ask('/turn', data.pcm)).complete })]); };
  tell({ type: 'enabled', value: true }); tell({ type: 'mode', value: 'automatic' }); if (smart) tell({ type: 'smart_turn', value: true });
  for (; n < pcm.length; n += BLOCK) { while (queue.length && queue[0][0] <= n) await queue.shift()[1](); if (waiting != null && n >= waiting) { ends.push(ms(n - last)); waiting = null; } p.process([[pcm.subarray(n, n + BLOCK)]]); }
  return { early: ends.filter(t => t < 0).length, end: ends.find(t => t >= 0) ?? null };
}

for (const [i, item] of cfg.cases.entries()) { seed = i + 11; process.stdout.write(JSON.stringify({ i, ...(item.parts ? await pause(item) : await over(item)) }) + '\n'); }
process.exit(0);
