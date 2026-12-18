// Dictate, live (David, 2026-12-17): the words appear in the prompt box while you say them, the way a call shows
// your words as you talk, and are replaced as they firm up; the full pass when you stop has the last word.
//
// Two parts. dictationDraft() owns the box: the words go where the caret was, between the text before it and the
// text after it, which stay exactly as they were. liveDictation() turns the microphone's samples into those words
// with the same rolling transcriber a call uses (partialTranscript.js), on the same terms as Open Mic: only when the
// warm GPU recognizer is ready. Anywhere else nothing shows until you stop, as before.
import { api } from './api.js';
import { createPartialTranscriber } from './partialTranscript.js';
import { getSpeechStatus, transcribePartial } from './voiceInput.js';

const BATCH_SAMPLES = 16000;   // the transcriber is handed about a second at a time, as a call's recorder does

// Pure: the box's text with `words` put between `before` and `after`, a space on either side where one is needed.
export function placeWords(before, after, words) {
  const text = String(words || '').trim();
  if (!text) return { value: before + after, caret: before.length };
  const lead = before && !/\s$/.test(before) ? ' ' : '';
  const tail = after && !/^\s/.test(after) ? ' ' : '';
  return { value: before + lead + text + tail + after, caret: before.length + lead.length + text.length };
}

// The prompt box while one dictation runs. Words are written only while the box is as this last left it: once the
// person types, sends or the box is emptied, their text wins and nothing more is written into it.
export function dictationDraft(input) {
  const original = input.value;
  // The caret, or the end of a selection: a selection is never replaced, the text typed before stays.
  const at = Math.min(original.length, Math.max(0, Number(input.selectionEnd ?? original.length)));
  const keepStart = input.selectionStart ?? at, before = original.slice(0, at), after = original.slice(at);
  let written = original, shown = '';
  const say = () => input.dispatchEvent(new Event('input'));
  const write = words => {
    const next = placeWords(before, after, words);
    input.value = next.value; written = next.value; shown = String(words || '').trim();
    try { input.setSelectionRange(next.caret, next.caret); } catch { /* not a text field */ }
    say();
  };
  const untouched = () => input.value === written;
  return {
    get shown() { return shown; },
    // Words heard so far. False when the box has changed under it (the words are then left alone).
    interim(words) { if (!untouched() || !String(words || '').trim()) return false; write(words); return true; },
    // The full pass's words. They replace the words heard so far; with none shown, they are added the old way, after
    // whatever is in the box now. False when the box was changed after live words were written: then it is left.
    final(words) {
      const text = String(words || '').trim();
      if (!text) return false;
      if (untouched()) { write(text); return true; }
      if (shown) return false;
      const existing = input.value.trim();
      input.value = existing ? `${existing} ${text}` : text; written = input.value; shown = text;
      say();
      return true;
    },
    // Escape: the box as it was before dictating, caret and selection back where they were.
    restore() {
      if (!untouched() || written === original) return false;
      input.value = original; written = original; shown = '';
      try { input.setSelectionRange(keepStart, at); } catch { /* not a text field */ }
      say();
      return true;
    },
  };
}

// Which recognizer live words use: the call's (Small) on the warm CUDA server, as Open Mic decides it. Null when there
// is none; then nothing rolls.
export async function liveRecognition({ status = getSpeechStatus, request = api } = {}) {
  try {
    const speech = await status();
    if (!speech?.acceleration?.configured) return null;
    const name = speech.call_model || 'small.en';
    if (!(speech.models || []).some(item => item.name === name && item.downloaded)) return null;
    const ready = await request('/api/speech/prepare', { method: 'POST', toast: false, body: JSON.stringify({ model: name, backend: 'auto' }) });
    return ready?.engine === 'cuda' ? { model: name, backend: 'auto' } : null;
  } catch { return null; }
}

// The microphone's samples in, words out (onWords). Samples that arrive before the recognizer is ready are kept, so
// the first words show too. close() stops it; nothing is said after that.
export function liveDictation({ onWords, recognize = liveRecognition, send = transcribePartial } = {}) {
  let partials = null, closed = false, held = [], pending = [], pendingLength = 0;
  const flush = () => {
    if (!pendingLength) return;
    const out = new Float32Array(pendingLength); let offset = 0;
    for (const part of pending) { out.set(part, offset); offset += part.length; }
    pending = []; pendingLength = 0;
    if (partials) partials.push(out); else held.push(out);
  };
  const ready = Promise.resolve().then(() => recognize()).then(recognition => {
    if (closed || !recognition) { held = []; return false; }
    partials = createPartialTranscriber({
      send: (wav, signal) => send(wav, { signal, model: recognition.model, backend: recognition.backend }),
      onText: text => { if (!closed) onWords?.(text); },
    });
    partials.begin();
    for (const part of held) partials.push(part);
    held = [];
    return true;
  }, () => false);
  return {
    ready,
    get rolling() { return !!partials && !partials.state.disabled && !closed; },
    push(pcm) {
      if (closed || !pcm?.length) return;
      pending.push(pcm); pendingLength += pcm.length;
      if (pendingLength >= BATCH_SAMPLES) flush();
    },
    close() { closed = true; partials?.cancel(); held = []; pending = []; pendingLength = 0; },
  };
}
