// What a call is doing, in plain words (chatCall.js, kipCall.js). Pure; scripts/test_chat_call.cjs.
import { activity, stepsFromLive } from './chatWorkModel.js';

const short = (text, most = 60) => { const flat = String(text || '').replace(/\s+/g, ' ').trim().replace(/[.…]+$/, ''); return flat.length > most ? `${flat.slice(0, flat.lastIndexOf(' ', most) > 0 ? flat.lastIndexOf(' ', most) : most)}…` : flat; };

/** The step running now in the chat's own turn ("Reading plan.md"), '' while none is. `entry`: chatStream.getInFlight. */
export function workStep(entry) {
  if (entry?.status !== 'processing') return '';
  const steps = stepsFromLive(entry.toolSteps || []);
  return steps.some(step => step.running) ? activity(steps) : '';
}
/** The line while the call works or thinks: the step running now, else the work by its name; no work yet: thinking. */
export function workingWords({ state = '', working = false, workTitle = '', workStep: step = '' } = {}) {
  const doing = short(step) || short(workTitle);
  if (working || step) return doing ? `Working · ${doing}` : 'Working…';
  return state === 'thinking' ? 'Thinking…' : 'Working…';
}
