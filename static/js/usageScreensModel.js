// Where did my usage go? (Fable 2.4.0 Token and Context screens 01-08; host feature usage_screens). The pure part: what each
// screen shows, worked out from the answers of GET /api/sessions/{id}/context, /context/inspect, /usage, /api/runs/{id} and
// /api/bot-assignments/{id}/work and /budget. No DOM here (scripts/test_usage_screens.cjs checks it). Rules the screens keep:
// a figure the server did not send is unknown and says so, never 0; an estimate says "estimated"; a total that leaves runs out
// says "Partial"; occupancy (the ring) and distribution (the strip) are different questions; cache reads still take room.

export const NA = 'n/a';
const num = value => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/** 37400 -> "37.4k", 200000 -> "200k", 950 -> "950". */
export function short(n) {
  n = num(n);
  if (n === null) return NA;
  if (n >= 1e6) return `${+(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M`;
  if (n >= 1e3) return `${+(n / 1e3).toFixed(n >= 1e5 ? 0 : 1)}k`;
  return String(Math.round(n));
}

/** Screen 01's ring: occupancy against capacity. No capacity, no ring (never an empty circle); no reading, nothing. */
export function ringModel(context) {
  const used = num(context?.used_tokens);
  if (!context || context.available === false || used === null) return { known: false, label: 'Context unavailable for this chat.' };
  const capacity = num(context.capacity_tokens) > 0 ? context.capacity_tokens : null;
  const raw = num(context.percent) ?? (capacity ? used / capacity * 100 : null);
  const percent = raw === null ? null : Math.min(100, Math.max(0, raw));
  const estimated = !!(context.estimated_occupancy || context.estimated_capacity);
  return {
    known: true, used, capacity, percent, fraction: percent === null ? null : percent / 100,
    percentText: percent === null ? '' : `${percent >= 10 ? Math.round(percent) : +percent.toFixed(1)}%`,
    headline: capacity ? `${short(used)} of ${short(capacity)}` : `${short(used)} in context`,
    sub: estimated ? 'In context now · estimated' : 'In context now',
    level: percent === null ? '' : percent >= 90 ? 'full' : percent >= 70 ? 'high' : '',
    label: capacity ? `${used.toLocaleString('en-US')} of ${capacity.toLocaleString('en-US')} tokens in context${estimated ? ', estimated' : ''}`
      : `${used.toLocaleString('en-US')} tokens in context`,
  };
}

const PART_ROWS = [
  ['system prompt and tools', 'tools', 'Tools and instructions', p => p.measured ? 'Includes workspace rules' : (p.reason || 'Not measured')],
  ['conversation', 'conversation', 'Conversation', p => p.measured === false ? (p.reason || 'Not measured') : 'Messages and summary'],
  ['bot resources', 'resources', 'Bot resources', () => 'Notebook and shared notes'],
  ['added by Kairos', 'added', 'Added by Kairos', () => 'Notes Kairos put beside your messages'],
];

const partTokens = part => num(part?.size?.tokens) ?? (num(part?.last_plan?.planned_bytes) === null ? null : Math.round(part.last_plan.planned_bytes / 4));

/** Screen 01's rows and strip. Each row is {key, label, detail, tokens (null = unknown), estimated}. When nothing is split
 *  the answer is one "Whole prompt" row: attribution is never made up. */
export function partRows(inspect, context) {
  const parts = Array.isArray(inspect?.parts) ? inspect.parts : [];
  const rows = [];
  for (const [name, key, label, detail] of PART_ROWS) {
    const part = parts.find(p => p.part === name);
    if (part) rows.push({ key, label, detail: detail(part), tokens: partTokens(part), estimated: true });
  }
  const saved = parts.find(p => p.part === 'saved tool results');
  if (saved?.count) rows.push({ key: 'results', label: 'File and tool results', detail: `${saved.count} saved · read again only when asked`, tokens: null, estimated: true, count: saved.count });
  if (!rows.some(r => r.tokens !== null)) {
    const used = num(context?.used_tokens);
    return [{ key: 'whole', label: 'Whole prompt', detail: 'Parts are not available for this model', tokens: used, estimated: false }];
  }
  return rows;
}

const HUES = ['var(--k-night-gold)', 'var(--m-body-b5c7a5)', 'var(--m-body-cdbfd9)', 'var(--k-night-working)', 'var(--k-rose)'];
/** The strip: each known part as a share of what is used. A part with unknown size has no segment. */
export function segments(rows, used) {
  const known = rows.filter(r => r.tokens !== null && r.tokens > 0);
  const total = Math.max(num(used) ?? 0, known.reduce((sum, r) => sum + r.tokens, 0)) || 1;
  return known.map((r, i) => ({ key: r.key, label: r.label, tokens: r.tokens, widthPercent: Math.max(1.5, r.tokens / total * 100), hue: HUES[i % HUES.length] }));
}

/** Screen 02: the counts first, then the top three groups. The size of a saved result is not recorded, so none is claimed. */
export function resultsModel(inspect) {
  const part = (inspect?.parts || []).find(p => p.part === 'saved tool results');
  if (!part) return { known: false, count: 0, groups: [] };
  return { known: true, count: part.count || 0, groups: (part.groups || []).slice(0, 3).map(g => ({ label: g.label, count: g.count })),
    note: 'Saved in full. They take room only when read again.' };
}

/** Screen 03: current against projected. Approximate: the replay budget caps the conversation. Null when it cannot be said. */
export function projection(inspect, context) {
  const used = num(context?.used_tokens);
  const conversation = (inspect?.parts || []).find(p => p.part === 'conversation');
  const now = num(conversation?.size?.tokens), budget = num(conversation?.replay_budget?.tokens);
  if (used === null || now === null || budget === null || budget >= now) return null;
  const saved = now - budget;
  return { approximate: true, current: used, projected: Math.max(0, used - saved), saved,
    text: `About ${short(saved)} fewer tokens. A rough preview, not a promise.` };
}

/** The chat's last turn among the runs the server sent (it is asked for turns only): a summary written between turns, or other side work, is not a turn. */
export const lastTurn = runs => (Array.isArray(runs) ? runs : []).find(r => !r.purpose && r.surface === 'chat') || null;

// What a request was for, in words (core/runs.py _purpose).
const PURPOSE_TEXT = { reply: 'Your message', tool_round: 'After a tool', continue: 'Carried on' };

/** Screen 04: the last turn's requests from GET /api/runs/{id}: each with its own numbers, "Partial" when any are missing. */
export function receiptModel(run) {
  if (!run) return { known: false, requests: [], partial: true, note: 'No turn recorded yet.' };
  const attempts = Array.isArray(run.attempts) ? run.attempts : [];
  const requests = attempts.map((a, i) => ({
    n: i + 1, status: a.status || 'finished', seconds: num(a.seconds), purpose: a.purpose || '',
    input: num(a.input_tokens), output: num(a.output_tokens), cacheRead: num(a.cache_read_tokens), cacheWrite: num(a.cache_write_tokens),
    failed: !!a.status && a.status !== 'finished' && a.status !== 'ok',
    partial: [a.input_tokens, a.output_tokens].some(v => num(v) === null),
  }));
  const partial = !run.attempts_known || run.usage_complete === 0 || run.usage_complete === false || requests.some(r => r.partial);
  const input = attempts.reduce((sum, a) => sum + (num(a.input_tokens) || 0), 0);
  const output = attempts.reduce((sum, a) => sum + (num(a.output_tokens) || 0), 0);
  return { known: true, requests, partial, input: requests.length ? input : num(run.input_tokens), output: requests.length ? output : num(run.output_tokens),
    headline: requests.length ? `${requests.length} request${requests.length === 1 ? '' : 's'}` : 'Requests not recorded',
    note: partial ? 'Partial: the provider did not report every figure. Totals leave those out.' : 'Includes retries, failed work and summaries. Cache reads still take room.' };
}

/** A tool step's own label for a request row, in plain words. A number and its "s" stay on one line. */
export function requestText(r) {
  const bits = [PURPOSE_TEXT[r.purpose] || r.purpose.replace(/_/g, ' '), r.failed ? `${r.status}` : '', r.seconds === null ? '' : `${r.seconds < 10 ? r.seconds.toFixed(1) : Math.round(r.seconds)}\u00a0s`].filter(Boolean);
  return bits.join(' · ') || 'Request';
}

/** Screen 05: one shared total for the room's job. Rows are assignments; the total comes once from the job, so a parent
 *  subtotal is never added to its children. */
export function teamModel(work, budget) {
  if (!work) return { known: false, rows: [] };
  const usage = work.usage || {};
  const rows = (work.rows || []).map(r => ({ id: r.id, title: r.title || 'Assignment', depth: r.depth || 0, state: r.state, attempts: num(r.attempts), blocked: !!r.blocked }));
  const partial = (usage.unknown_token_runs || 0) > 0;
  return { known: true, rows, input: num(usage.input_tokens), output: num(usage.output_tokens), cacheRead: num(usage.cache_read_tokens),
    calls: num(usage.provider_calls), runs: num(usage.runs), partial,
    headline: `${rows.length} assignment${rows.length === 1 ? '' : 's'} · ${usage.provider_calls ?? 0} requests · ${short(usage.input_tokens)} input`,
    note: partial ? `Partial: ${usage.unknown_token_runs} run${usage.unknown_token_runs === 1 ? '' : 's'} reported no usage.` : 'Counted once however many assignments name a run.',
    allowance: allowanceModel(budget) };
}

/** Screen 07: the task allowance. Off by default (no ceiling set). Left includes what is reserved. */
export function allowanceModel(budget) {
  const ceiling = num(budget?.ceiling);
  if (ceiling === null) return { on: false, text: 'No allowance set for this task.' };
  const observed = num(budget.observed_input) || 0, reserved = num(budget.reserved) || 0;
  const left = num(budget.left) ?? ceiling - observed - reserved;
  return { on: true, ceiling, observed, reserved, left, fraction: Math.min(1, Math.max(0, (observed + reserved) / ceiling)),
    text: `${short(Math.max(0, left))} left of ${short(ceiling)} · ${short(reserved)} reserved`, estimate: true, paused: !!budget.paused };
}

/** Screen 08: the inline decision. States: ask, sending (duplicate actions frozen), approved, handled (done on another
 *  device), failed (the card stays; reconcile before a retry). Dismissal is never approval. */
export function decisionNext(state, event) {
  const table = { ask: { approve: 'sending', close: 'ask' }, sending: { ok: 'approved', conflict: 'handled', fail: 'failed' },
    failed: { retry: 'sending', refreshed: 'ask' }, handled: {}, approved: {} };
  return (table[state] || {})[event] || state;
}

export const DECISION_TEXT = {
  ask: 'This step would pass the allowance. Close the optional work, or allow one bounded review.',
  sending: 'Sending your choice…',
  approved: 'Allowed once for the next step.',
  handled: 'Already handled on another device. Showing the latest.',
  failed: 'Could not reach Kairos. Your choice is kept; check, then try again.',
};
