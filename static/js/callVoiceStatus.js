// What the call's voice view says, in words (2.4.0 audit rows 3, 10 and 35; host features voice_events and
// voice_stop_results). Pure: the server's `voice` object in, plain sentences out.

// The primary state while a connection is coming back: it outranks everything but ended.
export const reconnecting = voice => voice?.state === 'reconnecting';

// The four jobs, apart, so one never stands for another: the model that thinks, the recognition that heard you, the voice
// that speaks, and how the audio travels. A job nobody has reported yet says so, never a guess.
export function engineRows(engines) {
  if (!engines || typeof engines !== 'object') return [];
  const TRANSPORT = { turns: 'This computer, turn by turn', realtime: 'Realtime audio', phone: 'Phone line', discord: 'Discord voice' };
  const model = engines.model || {};
  return [
    { id: 'model', label: 'Model', text: model.name ? `${model.name}${model.kind && model.kind !== 'unknown' ? ` (${model.kind})` : ''}` : 'Not chosen yet' },
    { id: 'transcription', label: 'Hearing you', text: engines.transcription || 'Not reported yet' },
    { id: 'speaker', label: 'Voice', text: engines.speaker || 'Not reported yet' },
    { id: 'transport', label: 'Audio', text: TRANSPORT[engines.transport] || engines.transport || 'Not reported yet' },
  ];
}

// The result of Stop, in two sentences at most: the audio and the job, never one for the other. `result` is the server's
// { audio: { stopped }, job: { result, acknowledged } | null }.
export function stopWords(result) {
  if (!result || typeof result !== 'object') return '';
  const audio = result.audio?.stopped ? 'Audio stopped.' : 'The voice was already quiet.';
  const job = result.job;
  if (!job) return audio;
  const task = { cancelled: 'The task was cancelled.', stopping: 'The task has been asked to stop and is still winding down.',
    finished: 'The task had already finished.', unknown: 'That task is not part of this call.' }[job.result];
  return `${audio} ${task || 'The task is still running.'}`;
}
