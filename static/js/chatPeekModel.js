// "While you read" (2.4.0 Chats item 6, peek A): the pure rule of chatPeek.js, no DOM.
// Tested by scripts/test_chat_desktop_states.cjs.
import { stepVerb } from './chatWorkModel.js';

const base = path => String(path || '').split(/[\\/]/).filter(Boolean).pop() || '';
// A step's time: when it finished, else when it started (seconds or milliseconds since 1970).
const clock = (at, seconds = 0) => {
  const ms = Number(at) > 1e12 ? Number(at) : Number(at) * 1000;
  const when = new Date(ms ? ms + (Number(seconds) || 0) * 1000 : Date.now());
  return `${String(when.getHours()).padStart(2, '0')}:${String(when.getMinutes()).padStart(2, '0')}`;
};
/** The three newest steps of a live turn, newest last, as the card lists them. */
export function peekRows(steps = []) {
  return steps.slice(-3).map(step => {
    const failed = step.ok === false;
    const status = step.running ? 'checking' : failed ? 'failed' : 'passed';
    // A failed step says why (the first line of what it printed), as the board's "Heading wraps at 375 px".
    const why = failed ? String(step.output || '').split('\n').map(line => line.trim()).find(Boolean) : '';
    const detail = why ? why : step.kind === 'edit' || step.kind === 'read' ? base(String(step.target || '').split(/,\s*/)[0]) : String(step.target || '');
    return { id: step.id, status, title: stepVerb(step, { running: !!step.running }), detail: detail.length > 48 ? `${detail.slice(0, 47)}…` : detail, time: clock(step.at, step.running ? 0 : step.seconds) };
  });
}
