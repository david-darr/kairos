// Run now without waiting on the answer (Cloudflare plan U4). Through a Cloudflare address an answer slower than about
// 125 s comes back as a 524, so the pages ask the desktop to answer as soon as the run has started
// (`Prefer: respond-async`, routes/task_routes.py): the answer is the run's record, `outcome` "running" or "queued",
// and the page follows the run with what it already re-reads while something runs. A quick run, or an older
// desktop, still answers with the finished run, which reads the same way as before.
import { api } from './api.js';

export const RUN_AT_ONCE = { 'Content-Type': 'application/json', Prefer: 'respond-async' };

export const runGoing = run => !!run && (run.outcome === 'running' || run.outcome === 'queued');

export function runNow(id, options = {}) {
  return api(`/api/tasks/${id}/run`, { method: 'POST', ...options, headers: RUN_AT_ONCE });
}

// What a finished run says, as the Automations page has always toasted it: [text, kind].
export function runResult(name, run) {
  if (run.outcome === 'stopped') return [`${name} was stopped`, 'success'];
  if (run.error) return [`${name} failed: ${run.error}`, 'error'];
  if (run.delivered === false) return [`${name} ran, but delivery failed — check Settings > Connectors > Messaging`, 'error'];
  if (run.delivered === true) return [`${name} ran and delivered`, 'success'];
  if (run.delivery) return [`${name} ran; delivery didn't go through yet and will be tried again`, 'error'];
  return [`${name} ran`, 'success'];
}
