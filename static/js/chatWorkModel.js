// The work strip's rules, with no page in them (chat workspace A2, 2026-12-04; static/js/chatWorkStrip.js draws them,
// scripts/test_chat_work_strip.cjs checks them). A reply's steps come two ways: live, as the feed's tool_step packets
// (started and finished share an id), and saved, as the reply's `work` (core/work_steps.py). Both become the same
// step shape here: { id, name, kind, target, ok, seconds, at, chip, running, textAt }.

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
      if (packet.output) step.output = String(packet.output);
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
// A name as the line shows it: a target clipped for display (`head … tail`) keeps its head.
const shown = name => (name.includes(' … ') ? `${name.split(' … ')[0].trimEnd()}…` : name);

// A step's words. With a target the verb is short and the target follows ("Ran npm test", "Edited x.py"); with none it
// is a whole plain phrase ("Ran a command", "Used a skill").
const PAST = { terminal: 'Ran', edit: 'Edited', read: 'Read', search: 'Searched for', web: 'Fetched' };
const PAST_BARE = { terminal: 'Ran a command', edit: 'Edited a file', read: 'Read a file', search: 'Searched the web', web: 'Fetched a page', browser: 'Used the browser',
  computer: 'Used the computer', memory: 'Used memory', skills: 'Used a skill', agent: 'Worked with an agent' };
const PRESENT = { terminal: 'Running', edit: 'Editing', read: 'Reading', search: 'Searching for', web: 'Fetching' };
const PRESENT_BARE = { terminal: 'Running a command', edit: 'Editing a file', read: 'Reading a file', search: 'Searching the web', web: 'Fetching a page', browser: 'Using the browser',
  computer: 'Using the computer', memory: 'Using memory', skills: 'Using a skill', agent: 'Working with an agent' };
// A read that is really a look around: Grep searches, Glob finds, ls lists.
const LOOKS = [[/^(grep|search_files|grep_search)$/i, 'Searched files for', 'Searching files for'], [/^(glob|find_files|find_by_name)$/i, 'Looked for', 'Looking for'], [/^(ls|list_dir|list_files|list_directory)$/i, 'Listed', 'Listing']];
/** A tool's name in plain words: "mcp__server__make_chart" is "make chart". */
export function toolName(name) {
  const text = String(name || '');
  const tool = text.startsWith('mcp__') ? text.split('__').slice(2).join(' ') || text.split('__')[1] || '' : text;
  return tool.replace(/[_-]+/g, ' ').trim();
}

/** One step's label, past tense ("Ran", "Edited", "Used a skill") or present while it runs. The target is the caller's to draw in code type. */
export function stepVerb(step, { running = false } = {}) {
  if (step.kind === 'connector' && step.chip) return running ? `Using ${step.chip.name}` : [step.chip.name, step.chip.account, step.chip.action].filter(Boolean).join(' · ');
  const has = !!step.target;
  if (step.kind === 'edit' && /^write(_to_file)?$/i.test(step.name) && has) return running ? 'Writing' : 'Wrote';
  const look = step.kind === 'read' && has && LOOKS.find(([test]) => test.test(step.name));
  if (look) return look[running ? 2 : 1];
  const words = (has && (running ? PRESENT : PAST)[step.kind]) || (running ? PRESENT_BARE : PAST_BARE)[step.kind];
  if (words) return words;
  const tool = toolName(step.name);
  return `${running ? 'Using' : 'Used'} ${tool || 'a tool'}`;
}

/** What the reply is doing now, for the live header after "Working ·": the running step in plain words, else thinking or writing. */
export function activity(steps, { answering = false } = {}) {
  const current = [...steps].reverse().find(s => s.running);
  if (!current) return answering ? 'Writing the reply' : 'Thinking';
  if (current.kind === 'connector') return stepVerb(current, { running: true });
  // Only a file is named in the header: a command or a query is too long for one calm line.
  if ((current.kind === 'edit' || current.kind === 'read') && current.target && !LOOKS.some(([test]) => test.test(current.name)))
    return `${stepVerb(current, { running: true })} ${shown(base(String(current.target).split(/,\s*/)[0]))}`;
  return (PRESENT_BARE[current.kind] || stepVerb({ ...current, target: '' }, { running: true }));
}

/** The kinds of step so far, once each in the order they first ran, for the header's icons: [{ kind, chip? }]. */
export function stepKinds(steps) {
  const seen = new Set(), out = [];
  for (const step of steps) {
    const key = step.kind === 'connector' ? `connector:${step.chip?.name || ''}` : step.kind;
    if (seen.has(key)) continue;
    seen.add(key); out.push({ kind: step.kind, ...(step.chip ? { chip: step.chip } : {}) });
  }
  return out;
}

export function duration(seconds) {
  const s = Math.max(0, Math.round(seconds || 0));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const files = list => new Set(list.map(s => s.target).filter(Boolean)).size || list.length;
// One phrase per kind of work, in the order the reply first did it: "read 3 files", "edited App.jsx", "ran 2 commands".
function phrase(kind, list) {
  if (kind === 'connector') return [...new Set(list.map(s => s.chip?.name).filter(Boolean))].map(name => `used ${name}`).join(', ') || 'used a connector';
  if (kind === 'edit') {
    const names = [...new Set(list.flatMap(s => String(s.target || '').split(/,\s*/)).filter(Boolean).map(target => shown(base(target))))];
    const verb = list.every(s => /^write$/i.test(s.name)) ? 'wrote' : 'edited';
    return names.length === 1 ? `${verb} ${names[0]}` : `${verb} ${plural(names.length || list.length, 'file')}`;
  }
  const n = list.length;
  return { read: `read ${plural(files(list), 'file')}`, terminal: n === 1 ? 'ran a command' : `ran ${n} commands`,
    search: n === 1 ? 'searched the web' : `searched ${n} times`, web: n === 1 ? 'fetched a page' : `fetched ${n} pages`,
    browser: 'used the browser', computer: 'used the computer', memory: 'used memory', skills: n === 1 ? 'used a skill' : `used ${n} skills`,
    agent: 'worked with an agent' }[kind] || (n === 1 ? `used ${toolName(list[0].name) || 'a tool'}` : `used ${n} tools`);
}

/**
 * The steps as the open strip lists them: repeats in a row fold into one line ("Read 3 files", "Ran 2 commands"), so a
 * long turn stays short. Each is { key, kind, steps, label, running, failed }; `label` is '' for a step on its own.
 */
export function stepGroups(steps) {
  const out = [];
  for (const step of steps) {
    const same = step.kind === 'connector' ? `connector:${step.chip?.name || ''}` : step.kind === 'other' ? `other:${step.name}` : step.kind;
    const last = out[out.length - 1];
    if (last && last.same === same) last.steps.push(step);
    else out.push({ same, key: `g${step.id}`, kind: step.kind, steps: [step] });
  }
  return out.map(({ same, ...group }) => {
    const list = group.steps, n = list.length;
    const text = n === 1 ? '' : group.kind === 'other' ? `used ${toolName(list[0].name) || 'a tool'} ${n} times` : phrase(group.kind, list);
    return { ...group, label: text.charAt(0).toUpperCase() + text.slice(1), running: list.some(s => s.running), failed: list.filter(s => s.ok === false).length };
  });
}

/** A turn of hundreds of steps lists its newest `last` lines; the ones before fold into one line. { earlier, shown }. */
export const MOST_LINES = 30, LAST_LINES = 20;
export function foldEarlier(groups, { most = MOST_LINES, last = LAST_LINES } = {}) {
  return groups.length > most ? { earlier: groups.slice(0, -last), shown: groups.slice(-last) } : { earlier: [], shown: groups };
}

/** More files than this under a reply are one card, "284 files changed · View", as on a phone. */
export const MOST_CARDS = 12;

/**
 * The strip's one line. Over, it is what the reply did in plain words, each kind once ("Read 3 files, edited App.jsx").
 * While it runs it is "Working · <what it is doing now>" (`answering`: the answer has started). `tail` is the time while
 * it runs, `failed` how many steps failed.
 */
export function summaryLine(steps, { running = false, elapsed = 0, answering = false } = {}) {
  const failed = steps.filter(s => s.ok === false).length;
  if (running) return { state: 'running', text: `Working · ${activity(steps, { answering })}`, tail: duration(elapsed), failed };
  const byKind = new Map();
  for (const step of steps) {
    if (!byKind.has(step.kind)) byKind.set(step.kind, []);
    byKind.get(step.kind).push(step);
  }
  const text = [...byKind].map(([kind, list]) => phrase(kind, list)).join(', ');
  return { state: failed ? 'failed' : 'done', text: text.charAt(0).toUpperCase() + text.slice(1), tail: '', failed };
}

/** The files a step wrote, for links in the open strip: an edit that did not fail and names a path. */
export function stepFiles(step) {
  if (step.kind !== 'edit' || step.ok === false || !step.target) return [];
  return String(step.target).split(/,\s*/).filter(path => path && FILE.test(path));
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
    for (const path of stepFiles(step)) {
      if (seen.has(path)) continue;
      seen.add(path); out.push({ path, name: shown(base(path)) });
    }
  }
  return out;
}
