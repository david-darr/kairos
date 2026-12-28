// Is what the microphone heard over Kairos's voice a real interruption? (Chats and bot calls, local voice.)
//
// The barge-in detector (speechSegments.js BargeIn) only hears energy: it pauses Kairos's voice at once, but energy is
// also a cough, a door, a chair, or Kairos's own voice leaking back from the speaker. So the reply is cancelled only
// once the words are known:
//   'turn'  real words: interrupt. "no", "stop", "wait" (backchannel.js TAKES_THE_FLOOR) and a name always are.
//   'nod'   "mm-hm", "yeah" (backchannel.js): Kairos carries on.
//   'echo'  the words are Kairos's own, heard back through the speaker: Kairos carries on.
//   'noise' no words, a sound tag ("[coughing]"), or what the recognizer makes of noise ("you", "thank you").
import { isBackchannel, TAKES_THE_FLOOR } from './backchannel.js';

const NOISE_TEXT = new Set(['you', 'thank you', 'thanks', 'thanks for watching', 'thank you for watching', 'bye']);
const words = text => String(text || '').toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').split(/\s+/).map(w => w.replace(/^'+|'+$/g, '')).filter(Boolean);

export function bargeVerdict(text, { asked = false, spoken = [], names = [] } = {}) {
  const plain = String(text || '').replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g, ' ');
  const list = words(plain);
  if (!list.length) return 'noise';
  const named = new Set(names.flatMap(words));
  if (list.some(word => TAKES_THE_FLOOR.has(word) || named.has(word))) return 'turn';
  if (isBackchannel(plain, asked)) return 'nod';
  if (NOISE_TEXT.has(list.join(' '))) return 'noise';
  // Echo: (nearly) every word was in what Kairos was saying when the voice was paused.
  const said = new Set([].concat(spoken || []).slice(-2).flatMap(words));
  if (said.size && list.filter(word => said.has(word)).length >= Math.max(1, Math.ceil(list.length * .8))) return 'echo';
  return 'turn';
}
