// The Node half of scripts/bench_call_streams.py: a call's turn and its first sentence's voice, through the checkout's
// own static/js/callTransport.js readEvents, against the checkout's own routes on loopback.
//   node bench_call_streams.mjs <checkout> <base url> <turns> <auto|ndjson>   -> prints a JSON list, one entry per turn
import fs from 'node:fs';
import path from 'node:path';

const [root, base, count, accept] = process.argv.slice(2);
const source = fs.readFileSync(path.join(root, 'static/js/callTransport.js'), 'utf8').replace(/^import .*;\r?\n/gm, '');
const { readEvents } = await import('data:text/javascript;base64,' + Buffer.from('const api=()=>{};\n' + source).toString('base64'));
const seen = { type: '', speak: '' };
const realFetch = globalThis.fetch;
// Relative paths as the page sends them; `ndjson` takes the Accept header away (an old client).
globalThis.fetch = async (url, options = {}) => {
  const headers = { ...(options.headers || {}) };
  if (accept === 'ndjson') delete headers.Accept;
  const response = await realFetch(base + url, { ...options, headers });
  const type = response.headers.get('content-type') || '';
  if (url.endsWith('/speak')) seen.speak = type; else seen.type = type;
  return response;
};

const now = () => performance.now();
const turns = [];
for (let i = 0; i < Number(count) + 3; i++) {
  const started = now();
  let firstEvent = null, firstAudio = null, text = '', speaking = null;
  await readEvents('/api/agent-calls/bench/turn', { text: 'Hello', request_id: 'r' + i }, undefined, event => {
    firstEvent ??= now() - started;
    if (event.type === 'text') text += event.delta;
    if (!speaking && text.includes('.')) {
      speaking = readEvents('/api/agent-calls/speak', { text: text.slice(0, text.indexOf('.') + 1), model: 'm', voice: 'v' }, undefined, item => {
        if (item.audio && firstAudio === null) firstAudio = now() - started;
      });
    }
  });
  const replyDone = now() - started;
  await speaking;
  if (i >= 3) turns.push({ first_event: firstEvent, first_audio: firstAudio, reply_done: replyDone, type: seen.type, speak_type: seen.speak });  // three warm-up turns
}
process.stdout.write(JSON.stringify(turns));
