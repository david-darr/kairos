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

// The run a task still has to come beside its schedule: a retry, or one held until its model's limit resets
// (services/task_recovery.py, limit_watch.py). A one-time task whose time is used is off and can still have one, and so
// can one kept off that was started by hand or by a webhook (`begun_off`). One used by an older Kairos has no `once_used`:
// the time that is gone says it (services/task_service.py `may_go_on`).
const timeUsed = task => task.once_used ?? (task.schedule_kind === 'once' && !task.next_run_at);
export const runWaits = task => !!((task.retry_at || task.after_reset_at || task.access_runs?.length) && (task.enabled || timeUsed(task) || task.begun_off));

export function resetWords(task) {
  if (task.access_runs?.length && runWaits(task)) return 'runs once when it can reach what it needs';
  if (!task.after_reset_at || !runWaits(task)) return '';
  const day = new Date(task.after_reset_at * 1000);
  const time = { hour: 'numeric', minute: '2-digit' };
  return `runs once after the reset, ${day.toDateString() === new Date().toDateString() ? day.toLocaleTimeString([], time) : day.toLocaleString([], { weekday: 'short', ...time })}`;
}

// What a finished run says, as the Automations page has always toasted it: [text, kind].
export function runResult(name, run) {
  if (run.outcome === 'stopped') return [`${name} was stopped`, 'success'];
  if (run.error) return [`${name} failed: ${run.error}`, 'error'];
  if (run.delivery?.status === 'unknown') return [`${name} ran. Its message got no answer, so it may or may not have arrived`, 'error'];
  if (run.delivered === false) return [`${name} ran, but delivery failed — check Settings > Connectors > Messaging`, 'error'];
  if (run.delivered === true) return [`${name} ran and delivered`, 'success'];
  if (run.delivery) return [`${name} ran; delivery didn't go through yet and will be tried again`, 'error'];
  return [`${name} ran`, 'success'];
}
