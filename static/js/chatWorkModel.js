// The work strip's rules, with no page in them (chat workspace A2, 2026-12-04; static/js/chatWorkStrip.js draws them,
// scripts/test_chat_work_strip.cjs checks them). A reply's steps come two ways: live, as the feed's tool_step packets
// (started and finished share an id), and saved, as the reply's `work` (core/work_steps.py). Both become the same
// step shape here: { id, name, kind, target, ok, seconds, at, chip, running, textAt }.

export const KIND_LABEL = { terminal: 'Terminal', edit: 'Edited', read: 'Read', search: 'Search', web: 'Web', browser: 'Browser',
  computer: 'Computer', memory: 'Memory', skills: 'Skills', agent: 'Agent', other: 'Tools' };
const GROUPED = new Set(['read', 'search', 'web', 'memory']);   // a run of these folds into one row ("Read 4 files")
const MAX_CHIPS = 5;

/** Live packets (chatStream's toolSteps) to steps, one per call id, in the order they started. */
export function stepsFromLive(packets = []) {
  const byId = new Map(), order = [];
  for (const packet of packets) {
    if (!packet || packet.id == null) continue;
    let step = byId.get(packet.id);
    if (!step) { step = { id: packet.id, name: packet.name || '', kind: 'other', target: '', ok: null, seconds: null, at: packet.at ?? null, running: true, textAt: 0 }; byId.set(packet.id, step); order.push(step); }
    if (packet.phase === 'started') {
      step.name = packet.name || step.name; step.kind = packet.connector ? 'connector' : packet.kind || step.kind;
      step.target = packet.summary || step.target; step.at = packet.at ?? step.at; step.textAt = packet.text_at ?? step.textAt;
      if (packet.connector) step.chip = packet.connector;
    } else if (packet.phase === 'finished') {
      step.running = false; step.ok = packet.ok; step.seconds = packet.seconds ?? null;
      if (!step.target && packet.summary) step.target = packet.summary;
      step.textAt = Math.max(step.textAt, packet.text_at ?? 0);
    }
  }
  return order;
}

/** A saved reply's `work` to steps. */
export function stepsFromWork(work) {
  return (work?.steps || []).map((s, index) => ({ id: `w${index}`, name: s.name || '', kind: s.kind || 'other', target: s.target || '', ok: s.ok ?? null,
    seconds: s.seconds ?? null, at: s.at ?? null, running: false, textAt: 0, ...(s.chip ? { chip: s.chip } : {}) }));
}

const base = target => String(target || '').split(/[\\/]/).filter(Boolean).pop() || String(target || '');

/** What the strip's chips say: built-in kinds once each with a count, a connector call as its product chip. */
export function chipsOf(steps) {
  const chips = new Map();
  for (const step of steps) {
    const connector = step.kind === 'connector' && step.chip;
    const key = connector ? `c:${step.chip.product}:${step.chip.account || ''}:${step.chip.action || ''}` : `k:${step.kind}`;
    let chip = chips.get(key);
    if (!chip) { chip = { key, kind: step.kind, count: 0, targets: new Set(), failed: false, running: false, ...(connector ? { chip: step.chip } : {}) }; chips.set(key, chip); }
    chip.count++; if (step.target) chip.targets.add(step.target);
    chip.failed ||= step.ok === false; chip.running ||= step.running;
  }
  const list = [...chips.values()].map(chip => {
    const files = chip.targets.size || chip.count;
    const label = chip.chip ? [chip.chip.name, chip.chip.account, chip.chip.action].filter(Boolean).join(' · ')
      : chip.kind === 'edit' ? `Edited ${files} file${files === 1 ? '' : 's'}`
      : chip.kind === 'read' ? `Read ${files} file${files === 1 ? '' : 's'}`
      : KIND_LABEL[chip.kind] || 'Tools';
    const showCount = chip.count > 1 && !['edit', 'read'].includes(chip.kind);
    return { key: chip.key, kind: chip.kind, label: showCount ? `${label} ×${chip.count}` : label, failed: chip.failed, running: chip.running, ...(chip.chip ? { chip: chip.chip } : {}) };
  });
  return { shown: list.slice(0, MAX_CHIPS), more: Math.max(0, list.length - MAX_CHIPS) };
}

const PAST = { terminal: 'Ran', edit: 'Edited', read: 'Read', search: 'Searched', web: 'Fetched', browser: 'Browser', computer: 'Computer', memory: 'Memory', skills: 'Skill', agent: 'Agent' };
const PRESENT = { terminal: 'Running', edit: 'Editing', read: 'Reading', search: 'Searching', web: 'Fetching', browser: 'Using the browser', computer: 'Using the computer', memory: 'Using memory', skills: 'Using a skill', agent: 'Working with an agent' };

/** One step's label, past tense ("Ran", "Edited") or present while it runs. The target is the caller's to draw in code type. */
export function stepVerb(step, { running = false } = {}) {
  if (step.kind === 'connector' && step.chip) return running ? `Using ${step.chip.name}` : [step.chip.name, step.chip.account, step.chip.action].filter(Boolean).join(' · ');
  if (step.kind === 'edit' && /^write$/i.test(step.name)) return running ? 'Writing' : 'Wrote';
  return (running ? PRESENT : PAST)[step.kind] || (running ? `Running ${step.name}` : step.name || 'Step');
}

/** Consecutive steps of a foldable kind become one group; anything else stays a row. */
export function groupSteps(steps) {
  const rows = [];
  for (const step of steps) {
    const last = rows[rows.length - 1];
    if (GROUPED.has(step.kind) && last?.group && last.kind === step.kind) last.steps.push(step);
    else if (GROUPED.has(step.kind)) rows.push({ group: true, kind: step.kind, steps: [step] });
    else rows.push({ group: false, kind: step.kind, steps: [step] });
  }
  // A "group" of one is just a row.
  return rows.map(row => (row.group && row.steps.length === 1 ? { ...row, group: false } : row));
}

export function groupLabel(row) {
  const n = row.steps.length;
  const files = new Set(row.steps.map(s => s.target).filter(Boolean)).size || n;
  return row.kind === 'read' ? `Read ${files} file${files === 1 ? '' : 's'}` : row.kind === 'search' ? `Searched ${n} times`
    : row.kind === 'web' ? `Fetched ${n} pages` : `Used memory ${n} times`;
}

export function duration(seconds) {
  const s = Math.max(0, Math.round(seconds || 0));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

/** The header line: the running step ("Editing src/App.jsx…") or the result ("Worked 48s · 9 steps", " · 1 failed"). */
export function headerText(steps, { running, elapsed = 0, seconds = null } = {}) {
  const current = [...steps].reverse().find(s => s.running);
  if (running && current) return { lead: 'running', text: `${stepVerb(current, { running: true })}${current.target && current.kind !== 'connector' ? ' ' : ''}`, target: current.kind === 'connector' ? '' : base(current.target) || '', tail: `· ${duration(elapsed)}` };
  const failed = steps.filter(s => s.ok === false).length;
  const total = steps.length;
  const took = seconds != null ? seconds : elapsed;
  return { lead: running ? 'running' : failed ? 'failed' : 'done', text: `${running ? 'Working' : 'Worked'} ${duration(took)} · ${total} step${total === 1 ? '' : 's'}${failed ? ` · ${failed} failed` : ''}`, target: '', tail: '' };
}

/** Where the final answer starts in `text`, given the reply length at each tool step (core/work_steps.answer_start). */
export function answerStart(text, marks) {
  const size = text.length;
  const cuts = [...new Set((marks || []).map(m => Math.min(Math.max(Math.trunc(m) || 0, 0), size)))].sort((a, b) => a - b);
  if (!cuts.length) return 0;
  const edges = [0, ...cuts, size];
  for (let i = edges.length - 2; i >= 0; i--) if (text.slice(edges[i], edges[i + 1]).trim()) return edges[i];
  return size;
}

/**
 * A live reply split into working notes and the answer. While a step runs, everything said before it is notes and the
 * answer waits; once the reply is over, a reply that ended on a tool call answers with its last stretch of text.
 */
export function splitLive(text, steps, { finished = false } = {}) {
  const body = String(text || '');
  if (!steps.length) return { notes: '', answer: body, from: 0 };
  const marks = steps.map(s => s.textAt || 0);
  const from = finished ? answerStart(body, marks) : Math.min(Math.max(...marks), body.length);
  return { notes: body.slice(0, from).trim(), answer: body.slice(from), from };
}

/** A saved reply split by its `work.answer_from`. A reply whose cut leaves no answer shows whole. */
export function splitSaved(text, work) {
  const body = String(text || '');
  const from = Math.min(Math.max(Number(work?.answer_from) || 0, 0), body.length);
  const answer = body.slice(from);
  if (!work?.steps?.length || !answer.trim()) return { notes: '', answer: body, from: 0 };
  return { notes: body.slice(0, from).trim(), answer, from };
}

const FILE = /[\\/]|\.[A-Za-z0-9]{1,8}$/;
/** The files this reply wrote, once each in order, for its cards: edit steps that did not fail and name a path. */
export function fileCards(steps) {
  const seen = new Set(), out = [];
  for (const step of steps) {
    if (step.kind !== 'edit' || step.ok === false || !step.target) continue;
    for (const path of String(step.target).split(/,\s*/)) {
      if (!path || !FILE.test(path) || seen.has(path)) continue;
      seen.add(path); out.push({ path, name: base(path) });
    }
  }
  return out;
}
