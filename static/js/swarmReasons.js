// Why a team paused or stopped, or why a teammate's work was cut short, in plain words. The server keeps short codes
// (core/swarm/store.py, core/swarm/runtime.py, services/swarm_service.py); every page that shows one asks here. Pure;
// scripts/test_swarm_reasons.cjs reads the codes out of those files, so a new one without words fails there.
const WORDS = {
  manual: 'You paused it',
  manual_pause: 'You paused it',
  manual_stop: 'You stopped it',
  company_pause: 'It was cut short because the company paused',
  launch_cancelled: 'It was called off before it started',
  restart_recovery: 'Kairos closed while a teammate was working',
  stop_unconfirmed: 'Kairos could not confirm that a teammate stopped',
  worker_exceeded_reservation: 'A teammate used more tokens than it was given',
  mission_complete: 'The mission is complete',
  needs_owner: 'The team needs something from you',
  cycle_limit: 'It reached its cycle limit',
  stalled: 'It ended without a conclusion',
  shift_complete: 'The shift is complete',
  shift_ended: 'Its work window ended',
};
const SCOPES = { system: 'the company', run: 'this run', agent: 'a teammate', pool: 'the provider account' };
const capital = text => text[0].toUpperCase() + text.slice(1);

// One code in words. A sentence somebody wrote (it has a space) stays as it is; '' for nothing. `names`: agent id -> name.
export function reasonWords(code, names = new Map()) {
  const text = String(code ?? '').trim();
  if (!text) return '';
  if (Object.hasOwn(WORDS, text)) return WORDS[text];
  const [kind, scope = '', ...rest] = text.split(':');
  if (kind === 'worker_error') {
    const detail = rest.join(':').trim();
    return detail && detail !== scope ? `A teammate's work failed: ${detail}` : "A teammate's work failed";
  }
  const who = (scope === 'agent' && names.get(rest.join(':'))) || SCOPES[scope];
  if (kind === 'budget' && who) return `${capital(who)} reached the token limit set for it`;
  if (kind === 'missing_budget' && who) return `No token limit is set for ${who}`;
  if (kind === 'quota') return 'The provider account has too little allowance left';
  return /\s/.test(text) ? text : 'Unknown reason';
}

// A company's own reasons (its `reason` field: a JSON list), as one line. The work a pause cut short says nothing new
// beside the reason for that pause.
export function pauseReasons(reason, names) {
  let codes = reason;
  try { codes = JSON.parse(reason || '[]'); } catch { /* one plain code */ }
  codes = [].concat(codes ?? []).filter(Boolean);
  const own = codes.filter(code => code !== 'company_pause' && code !== 'launch_cancelled');
  return [...new Set((own.length ? own : codes).map(code => reasonWords(code, names)))].filter(Boolean).join('. ');
}
