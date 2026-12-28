import { el } from './api.js';

// Two cards from the 2.4.0 field reports (Designs/Field reports/spec.md, sections 3 and 4), drawn only from fields the
// server saved, so with their host features off nothing here ever shows:
//   accessPausedCard(check, ...)  a routine that could not reach what it needs and waits paused (routine_access_check;
//                                 services/routine_access.py `access_check`), with a fix button per problem
//   runFailureCard(run, ...)      why a scheduled run failed, how far it got, and the retry (task_run_recovery;
//                                 services/task_recovery.py: failure_heading, failure_advice, partial, retry_plan)
const ICON = {
  pause: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M9 5v14M15 5v14"/></svg>',
  check: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5 9-10"/></svg>',
  alert: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v6M12 16.5v.5"/></svg>',
  clock: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  circle: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="12" cy="12" r="8"/></svg>',
};
const icon = (name, cls = '') => { const node = el('span', { class: `field-icon ${cls}`.trim(), 'aria-hidden': 'true' }); node.innerHTML = ICON[name]; return node; };
const clock = (at) => new Date(at * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

// ---- the routine access check

// The list line's words for a paused routine: "Paused · needs sign-in", or "Paused · 2 things to fix".
export function pausedWord(check) {
  const problems = check?.problems || [];
  if (problems.length > 1) return `Paused · ${problems.length} things to fix`;
  const only = problems[0];
  if (!only) return 'Paused';
  return only.fix_kind === 'sign_in' ? 'Paused · needs sign-in' : only.fix_kind === 'allow' ? 'Paused · needs access' : only.fix_kind === 'key' ? 'Paused · needs your OK' : 'Paused · needs a fix';
}

const problemLine = (problem) => {
  if (problem.fix_kind === 'key') return `${problem.what} is an API key: each run costs money`;
  if (problem.fix_kind === 'sign_in') return `${problem.what} is signed out`;
  if (problem.fix_kind === 'allow') return `${problem.what} is turned off`;
  return `${problem.what}: ${String(problem.why || '').replace(/\.$/, '')}`;
};

export function accessPausedCard(check, { onFix } = {}) {
  const problems = check?.problems || [];
  const rows = problems.map(problem => {
    const label = problem.fix_kind === 'sign_in' ? 'Sign in' : ['allow', 'key'].includes(problem.fix_kind) ? 'Allow' : '';
    return el('li', { class: 'field-access-row', 'data-fix': problem.fix_kind || 'settings' }, [
      el('span', { class: 'field-access-what', text: problemLine(problem), title: problem.fix || '' }),
      label ? el('button', { type: 'button', class: `btn${problem.fix_kind === 'sign_in' ? ' primary' : ''} field-access-fix`, text: label,
        'aria-label': `${label}: ${problem.what}`, onclick: () => onFix?.(problem) })
        : el('span', { class: 'field-access-how', text: problem.fix || '' }),
    ]);
  });
  const asks = problems.length > 0 && problems.every(problem => problem.fix_kind === 'key');
  const title = asks ? 'Paused: it waits for your OK' : 'Paused: it can’t reach what it needs';
  const passed = (check?.passed || []).map(name => el('li', { class: 'field-access-row is-passed' }, [icon('check'), el('span', { text: name })]));
  return el('section', { class: 'field-access-card', role: 'status', 'aria-label': title }, [
    el('div', { class: 'field-access-head' }, [icon('pause'), el('span', { text: title })]),
    el('p', { class: 'field-access-note', text: asks ? 'One OK is enough for everything that runs by itself on this key. Or pick another model for it.' : 'Checked when it was turned on. It turns itself back on once these are fixed.' }),
    el('ul', { class: 'field-access-list' }, [...rows, ...passed]),
  ]);
}

// ---- a failed run

export function failedWord(task) {
  const run = task?.lastRun || {};
  const at = run.at ? ` ${clock(run.at)}` : '';
  return task?.retry_at ? `Failed${at} · trying again ${clock(task.retry_at)}` : `Failed${at}`;
}

// The run's steps as the design's list: what it did (ticked), the step it failed on, then what it never reached.
export function partialSteps(partial) {
  const steps = [];
  for (const tool of partial?.tools || []) steps.push({ text: `Used ${tool}`, state: 'done' });
  for (const file of partial?.files_changed || []) steps.push({ text: `Changed ${String(file).split(/[\\/]/).pop()}`, state: 'done' });
  for (const act of partial?.outward_actions || []) steps.push({ text: String(act), state: 'done' });
  return steps;
}

export function runFailureCard(run, { retryAt = null, waiting = 1, onDontRetry, onTryNow, onSteps } = {}) {
  const started = run.started_at || run.ran_at;
  const minutes = Number(run.duration_seconds) ? Math.max(1, Math.round(run.duration_seconds / 60)) : null;
  const day = started ? new Date(started * 1000) : null;
  const today = day && day.toDateString() === new Date().toDateString();
  const eyebrow = [day ? `${today ? 'Today' : day.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${clock(started)}` : null,
    minutes ? `Failed after ${minutes} min` : 'Failed'].filter(Boolean).join(' · ');
  const steps = partialSteps(run.partial);
  const plan = run.retry_plan;
  const retrying = !!(retryAt || plan?.at);
  const retry = el('div', { class: 'field-retry-line' }, [icon('clock'),
    el('span', { text: retrying ? `Trying again at ${clock(retryAt || plan.at)}${waiting > 1 ? ` · ${waiting} failed runs wait` : plan ? ` · try ${plan.try} of ${plan.of}` : ''}` : 'Won’t try again on its own' }),
    retrying ? el('button', { type: 'button', class: 'field-retry-stop', text: waiting > 1 ? 'Don’t retry any' : 'Don’t retry', onclick: () => onDontRetry?.() }) : null]);
  const kept = steps.length && retrying ? el('p', { class: 'field-run-kept', text: 'What it did so far is kept; the next try starts from there.' }) : null;
  return el('section', { class: 'field-run-failure', 'data-cause': run.failure_cause || 'other' }, [
    el('div', { class: 'field-run-eyebrow', text: eyebrow.toUpperCase() }),
    el('div', { class: 'field-run-cause', role: 'alert' }, [
      el('div', { class: 'field-run-cause-head' }, [icon('alert'), el('span', { text: run.failure_heading || 'The run failed' })]),
      el('p', { text: run.failure_advice || run.error || '' }),
    ]),
    steps.length ? el('div', { class: 'field-run-steps' }, [el('div', { class: 'field-run-steps-title', text: 'Got this far' }),
      el('ul', {}, [...steps.map(step => el('li', { class: 'is-done' }, [icon('check'), el('span', { text: step.text })])),
        el('li', { class: 'is-failed' }, [icon('alert'), el('span', { text: run.failure_heading || 'Failed here' })])])]) : null,
    retry,
    kept,
    el('div', { class: 'field-run-actions' }, [
      onSteps ? el('button', { type: 'button', class: 'btn', text: 'Open the steps', onclick: onSteps }) : null,
      el('button', { type: 'button', class: 'btn primary', text: 'Try now', onclick: () => onTryNow?.() }),
    ]),
  ]);
}
