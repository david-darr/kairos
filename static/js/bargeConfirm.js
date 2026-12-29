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
// Letters and numbers of any script are words; only English ones can be a nod (backchannel.js).
const words = text => String(text || '').toLowerCase().replace(/[^\p{L}\p{M}\p{N}' ]+/gu, ' ').split(/\s+/).map(w => w.replace(/^'+|'+$/g, '')).filter(Boolean);

// A scrap of Kairos's own voice is written down wrong ("the garden" as "the garbage"): most of its letters still follow each
// other in what was being said.
function soundsLike(heard, own) {
  if (heard.length < 4) return false;
  return own.some((_, at) => {
    const said = own.slice(at, at + 6).join('').slice(0, heard.length + 1);
    if (said.length < heard.length - 1) return false;
    let row = Array.from({ length: said.length + 1 }, (_x, i) => i);
    for (let i = 1; i <= heard.length; i++) { const next = [i]; for (let j = 1; j <= said.length; j++) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (heard[i - 1] !== said[j - 1])); row = next; }
    return Math.min(...row.slice(-3)) <= heard.length * .4;
  });
}

// What of `text` was not heard yet, from the start of the sentence the voice was in (the last of `heard`). Nothing heard, or a
// sentence that cannot be found again: all of it.
export function unheardPart(text, heard = []) {
  const full = String(text || ''), last = words([].concat(heard || []).at(-1)); if (!last.length) return full;
  const found = [...full.toLowerCase().matchAll(/[\p{L}\p{M}\p{N}']+/gu)].map(m => [m[0].replace(/^'+|'+$/g, ''), m.index]).filter(m => m[0]);
  for (let i = found.length - last.length; i >= 0; i--) if (last.every((word, k) => found[i + k][0] === word)) return full.slice(found[i][1]);
  return full;
}

export function bargeVerdict(text, { asked = false, spoken = [], names = [], short = false } = {}) {
  const plain = String(text || '').replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g, ' ');
  const list = words(plain);
  if (!list.length) return 'noise';
  // Kairos's own words, one after the other as it said them: its voice heard back, even with "no" or a name in them.
  // A single word is never judged by this: "no" may well be the person's.
  const own = [].concat(spoken || []).slice(-2).flatMap(words);
  if (list.length > 1 && own.some((_, at) => list.every((word, k) => own[at + k] === word))) return 'echo';
  const named = new Set(names.flatMap(words));
  const takes = list.some(word => TAKES_THE_FLOOR.has(word) || named.has(word));
  // Under a quarter of a second (`short`) holds one word: "no", "stop", "wait", a name. Anything else the recognizer makes of it
  // ("The car.") is a guess, and a word Kairos was just saying is Kairos.
  if (short && list.length <= 2) return list.every(word => own.includes(word)) ? 'echo' : takes ? 'turn' : isBackchannel(plain, asked) ? 'nod' : 'noise';
  if (takes) return 'turn';
  if (isBackchannel(plain, asked)) return 'nod';
  if (NOISE_TEXT.has(list.join(' '))) return 'noise';
  // Echo: (nearly) every word was in what Kairos was saying when the voice was paused.
  const said = new Set(own);
  if (said.size && list.filter(word => said.has(word)).length >= Math.max(1, Math.ceil(list.length * .8))) return 'echo';
  if (list.length <= 4 && soundsLike(list.join(''), own)) return 'echo';
  return 'turn';
}
