// Which cut a finished file shows (host feature studio_file_cuts; GET /api/tab-studio/videos/{id}/cuts): the words and rules
// for the Render card, History and the Delivery check. Pure: no page, no requests. Boards: "Kairos Studio: which cut a file
// shows". A cut is a project version, as History numbers it; the number in a file's name counts the renders of its format.
import { renderOver } from './studioEditorModel.js';

const FILE = /^(16-9|9-16|1-1)-([vw])(\d+)\.(mp4|mov|webm|gif)$/;
const ORDER = ['16:9', '9:16', '1:1'];
const pad = n => String(n).padStart(2, '0');

export function fileParts(file) {
  const found = FILE.exec(file || '');
  return found ? { aspect: found[1].replace('-', ':'), master: found[2] === 'v', number: Number(found[3]), type: found[4] } : null;
}
export const entryOf = (cuts, file) => cuts?.files?.[file] || null;
export const isOlder = entry => entry?.state === 'older';
const unsure = entry => entry?.state === 'older' || entry?.state === 'unknown';

const PART_WORDS = { look: 'look', characters: 'characters', tempo: 'tempo', frame_rate: 'frame rate', renderer: '3D renderer', music: 'music',
  voice: 'voice', captions: 'captions', overlays: 'overlay', sounds: 'sound' };
const MOST = 4;     // kinds of change told by name; the rest is counted
function shotWords(numbers) {
  if (numbers.length === 1) return `shot ${pad(numbers[0])}`;
  const first = numbers.slice(0, 2).map(pad).join(', ');
  return `shots ${first}${numbers.length > 2 ? ` and ${numbers.length - 2} more` : ''}`;
}
/** "shot 04, music" · "shots 02, 04 and 4 more" · "narration in shot 02". Empty when nothing says what changed. */
export function changedWords(changed) {
  if (!changed) return '';
  const list = [];
  if (changed.shots?.length) list.push(shotWords(changed.shots));
  if (changed.added?.length) list.push('new ' + shotWords(changed.added));
  if (changed.removed) list.push(changed.removed === 1 ? '1 shot removed' : `${changed.removed} shots removed`);
  if (changed.order) list.push('order of the shots');
  if (changed.narration?.length) list.push('narration in ' + shotWords(changed.narration));
  for (const part of changed.parts || []) list.push(PART_WORDS[part] || part);
  return list.length > MOST ? `${list.slice(0, MOST).join(', ')} and ${list.length - MOST} more` : list.join(', ');
}
const sinceWords = changed => { const words = changedWords(changed); return words ? `Changed since: ${words}` : ''; };

/** What a finished file's row says: the words on its button, the chips under it, and its spoken name. `mark` is the delivery
 *  label ({label, tone}) when it has one; on an older file only a label that needs the person stays beside "Older". */
export function fileRow(entry, mark, now) {
  if (!entry) return null;
  const kept = mark && (mark.tone === 'problem' || mark.tone === 'note') ? [mark] : [];
  if (entry.state === 'unknown') return { button: 'Download', spoken: '', quiet: true, chips: [{ label: 'Cut unknown', tone: 'note' }, ...kept] };
  const button = `Cut ${entry.cut}`;
  if (entry.state === 'older') return { button, spoken: `, cut ${entry.cut}, older`, quiet: true, chips: [{ label: 'Older', tone: 'note' }, ...kept] };
  if (entry.state === 'same') return { button, spoken: `, cut ${entry.cut}`, quiet: false, chips: kept.length ? kept : [{ label: `Same as cut ${now}`, tone: 'ok' }] };
  return { button, spoken: `, cut ${entry.cut}`, quiet: false, chips: mark ? [mark] : [] };
}

/** Which shots of a finished file an AI camera filmed: said beside it, as the file itself carries no mark. "" when there are none. */
export function filmedLine(entry) {
  const shots = entry?.filmed || [];
  return shots.length ? `${shotWords(shots).replace(/^s/, 'S')} ${shots.length === 1 ? 'was' : 'were'} filmed by AI. The file itself carries no mark.` : '';
}

export const liveJob = job => !renderOver(job);        // a stopped long render stays in the list as paused or interrupted
const JOB_KINDS = [undefined, null, '', 'render', 'long'];
/** The running render that will make this format from the video as it is now, or null. */
export function rendering(jobs, aspect, master, now) {
  return (jobs || []).find(j => liveJob(j) && JOB_KINDS.includes(j.kind) && j.aspect === aspect && (j.mode === 'workprint') === !master
    && (!Number.isFinite(j.version) || j.version >= now)) || null;
}
export function jobShare(job) {
  const match = /^rendering (\d+)\/(\d+)/.exec(job?.status || '');
  return match ? Math.round(Number(match[1]) / Number(match[2]) * 100) : null;
}

/** The one line over the Render card's files: about the masters shown there, never about a workprint alone. Null when every
 *  master shows the video as it is, or is being rendered again. {title, sub, action, aspects}: the button renders `aspects`. */
export function renderLine(cuts, masters, jobs) {
  if (!cuts) return null;
  const shown = masters.map(file => ({ file, aspect: fileParts(file).aspect, entry: entryOf(cuts, file) })).filter(m => m.entry);
  const waiting = shown.filter(m => unsure(m.entry) && !rendering(jobs, m.aspect, true, cuts.now));
  if (!waiting.length) return null;
  const old = waiting.filter(m => isOlder(m.entry)), about = old.length ? old : waiting;
  const some = about.length < shown.length || shown.length === 1;
  const names = about.map(m => m.aspect), aspects = waiting.map(m => m.aspect);
  const action = waiting.length === shown.length ? `Render cut ${cuts.now}` : `Render ${aspects.join(', ')}, cut ${cuts.now}`;
  if (!old.length) return { title: some ? `${names.join(', ')} may be older` : 'These files may be older',
    sub: about.length === 1 ? 'Its cut was not kept.' : 'Their cuts were not kept.', action, aspects };
  const numbers = [...new Set(old.map(m => m.entry.cut))].sort((a, b) => a - b);
  const first = old.find(m => m.entry.cut === numbers[0]);        // the oldest cut's list holds what the later ones miss too
  return { title: `${some ? names.join(', ') : 'These files'} ${names.length === 1 && some ? 'shows' : 'show'} ${numbers.length > 1 ? 'cuts' : 'cut'} ${numbers.join(' and ')}`,
    sub: sinceWords(first.entry.changed), action, aspects };
}

/** Delivery's line about its one file: {title, sub, action?, open?: file, render?: {aspect, mode}}, or null. */
export function deliveryLine(cuts, file, jobs) {
  const entry = entryOf(cuts, file), part = fileParts(file);
  if (!part || !unsure(entry)) return null;
  const title = isOlder(entry) ? `This file shows cut ${entry.cut}` : 'This file may be older';
  const sub = isOlder(entry) ? sinceWords(entry.changed) : 'Its cut was not kept.';
  const job = rendering(jobs, part.aspect, part.master, cuts.now);
  if (job) { const share = jobShare(job); return { title, sub: `Cut ${cuts.now} is rendering${share === null ? '' : ` · ${share}%`}` }; }
  const newer = Object.keys(cuts.files).map(name => ({ name, part: fileParts(name), entry: cuts.files[name] }))
    .filter(f => f.part?.type === 'mp4' && f.part.aspect === part.aspect && f.part.master === part.master && (f.entry.state === 'current' || f.entry.state === 'same'))
    .sort((a, b) => b.entry.cut - a.entry.cut || b.part.number - a.part.number)[0];
  if (newer) return { title, sub, action: `Open cut ${newer.entry.cut}`, open: newer.name };
  return { title, sub, action: `Render cut ${cuts.now}`, render: { aspect: part.aspect, mode: part.master ? 'master' : 'workprint' } };
}

/** Delivery's name for a file: "Cut 3 · Master · 16:9", and its type when it is no MP4. */
export function fileWords(cuts, file) {
  const part = fileParts(file), entry = entryOf(cuts, file);
  if (!part) return file || '';
  return `${entry?.cut ? `Cut ${entry.cut}` : 'Cut unknown'} · ${part.master ? 'Master' : 'Workprint'} · ${part.aspect}${part.type === 'mp4' ? '' : ` · ${part.type.toUpperCase()}`}`;
}
/** Delivery's list of files: the newest cut first, masters before workprints. Two renders of one cut are told apart by file. */
export function fileList(cuts, files, open) {
  const rows = files.map(file => ({ file, part: fileParts(file), entry: entryOf(cuts, file), words: fileWords(cuts, file) })).filter(r => r.part);
  rows.sort((a, b) => (b.entry?.cut || 0) - (a.entry?.cut || 0) || Number(b.part.master) - Number(a.part.master)
    || ORDER.indexOf(a.part.aspect) - ORDER.indexOf(b.part.aspect) || b.part.number - a.part.number);
  const count = rows.reduce((all, r) => all.set(r.words, (all.get(r.words) || 0) + 1), new Map());
  return rows.map(r => ({ value: r.file, name: count.get(r.words) > 1 ? `${r.words} · ${r.file}` : r.words, note: isOlder(r.entry) ? 'Older' : '', noteTone: 'note', on: r.file === open }));
}

/** The files made from one cut, for its History row: "Master 16:9, 9:16" · "Master 16:9 · Workprint 16:9". */
export function filesOfCut(cuts, version) {
  const made = { Master: new Set(), Workprint: new Set() };
  for (const [name, entry] of Object.entries(cuts?.files || {})) {
    const part = fileParts(name);
    if (part?.type === 'mp4' && entry.cut === version) made[part.master ? 'Master' : 'Workprint'].add(part.aspect);
  }
  return Object.entries(made).filter(([, set]) => set.size).map(([kind, set]) => `${kind} ${ORDER.filter(a => set.has(a)).join(', ')}`).join(' · ');
}

/** The delivery count on the Render card: "1 problem" · "6 passed" · "Not checked". */
export function checksWords(report) {
  if (!report) return 'Not checked';
  const checks = report.checks || [], failed = checks.length ? checks.filter(c => !c.ok).length : (report.failures || []).length;
  return failed ? `${failed} ${failed === 1 ? 'problem' : 'problems'}` : `${checks.filter(c => c.ok && !c.note).length} passed`;
}
/** A check that compared the file with "the timeline" compared it with the cut it was made from. */
export const checkWords = (entry, message) => isOlder(entry) ? String(message || '').replace('the timeline', `cut ${entry.cut}`) : message;
