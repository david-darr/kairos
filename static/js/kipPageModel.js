// Kip's page as designed (2.4.0, Designs/Kip "Kairos Kip", host feature kip_page): the pure half, tested in Node
// (scripts/test_kip_page_model.cjs). What kind of notice a card is, the words of its head, what a piece of work says on its one line,
// and the words of a call's ended card. kipPage.js draws them.

// A notice is one of Kip's server cards whose kind is one of five (services/kip_notices.py, the same mapping). Chat bubbles, chips,
// setup steps and work lines are not notices.
export const NOTICE_KINDS = ['needs', 'update', 'reminder', 'idea', 'morning'];
export const NOTICE_LABELS = { needs: 'Needs you', update: 'Update', reminder: 'Reminder', idea: 'An idea', morning: 'Your morning note' };
const BY_CARD = { reminder: 'reminder', suggestion: 'idea', proactive: 'idea', brief: 'morning', prep: 'update', checkin: 'update' };
// The cards that are one line in the conversation: a piece of work, its own or handed to a bot.
export const WORK_CARDS = new Set(['task_link', 'make']);

export function noticeKind(message) {
  if (message?.type !== 'fd_card') return null;
  const data = message.fd_data && typeof message.fd_data === 'object' ? message.fd_data : {};
  if (NOTICE_KINDS.includes(data.notice)) return data.notice;
  // A morning note written as a proactive card is still "Your morning note" (the Kip spec's name for it).
  if (message.fd_kind === 'proactive' && (data.note_kind || 'morning') === 'morning') return 'morning';
  return BY_CARD[message.fd_kind] || null;
}

const pad = n => String(n).padStart(2, '0');
const startOfDay = date => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
// The time on a notice's head: "9:41" today, "Yesterday 6:10 PM", else the weekday or the date with the time.
export function noticeTime(ts, now = Date.now() / 1000) {
  const at = new Date(Number(ts) * 1000), today = new Date(now * 1000);
  if (!Number.isFinite(at.getTime()) || !ts) return '';
  const clock = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const days = Math.round((startOfDay(today) - startOfDay(at)) / 86400000);
  if (days === 0) return clock.replace(/\s?[AP]M$/i, '');
  if (days === 1) return `Yesterday ${clock}`;
  if (days > 1 && days < 7) return `${at.toLocaleDateString([], { weekday: 'long' })} ${clock}`;
  return `${at.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${clock}`;
}

// A piece of work's state, as the line and the dock say it.
export const WORK_STATES = { working: 'working', needs_input: 'needs you', ready_for_review: 'done', resolved: 'done', failed: 'failed' };
export const workState = state => WORK_STATES[state] || 'working';
// "Kip · done": who has it, then its state. A task handed to a bot names the bot.
export function workWho(task, kipName = 'Kip') {
  const who = String(task?.bot_name || task?.assignee_name || task?.delegated_to_name || '').trim() || kipName;
  return `${who} · ${workState(task?.state)}`;
}
// "New replies" shows while the work has something the person has not read: a reply after they last opened it.
export function hasNewReplies(task, seenAt = 0) {
  if (!task) return false;
  const at = Number(task.updated_at) || 0;
  return task.state !== 'working' && at > (Number(seenAt) || 0) && at > (Number(task.created_at) || 0);
}
// "finished in 2 min" / "working for 3 min" / "for 1 h 5 min".
export function workDuration(task, now = Date.now() / 1000) {
  const start = Number(task?.created_at) || 0;
  if (!start) return '';
  const end = task.state === 'working' ? now : Number(task.updated_at) || now;
  const minutes = Math.max(1, Math.round((end - start) / 60));
  const span = minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ''}`;
  return task.state === 'working' ? `working for ${span}` : `finished in ${span}`;
}

// The call ended card: "1:11 · Call ended", then two sentences of what was said.
export function callClock(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  return `${Math.floor(s / 60)}:${pad(s % 60)}`;
}
export const callEndedLine = seconds => (Number.isFinite(Number(seconds)) && Number(seconds) > 0 ? `${callClock(seconds)} · Call ended` : 'Call ended');
export function twoSentences(text, max = 2) {
  const flat = String(text || '').replace(/[*_`#>]+/g, '').replace(/\s+/g, ' ').trim();
  if (!flat) return '';
  const parts = flat.match(/[^.!?]+[.!?]+(\s|$)|[^.!?]+$/g) || [flat];
  return parts.slice(0, max).join('').trim();
}

// The "New" line sits above the oldest unread notice (kip_notices new_from), else above the first reply the person has not read.
export function newLineKey(inbox) {
  return typeof inbox?.new_from === 'string' && inbox.new_from ? inbox.new_from : null;
}

// The dock (what Kip has going): every piece of work that is running, waiting on you, or done and not yet put away, newest first.
// One entry: { id, title, who, status: working | needs | done, tail: "2 min" | "Needs you" | "Done" }. `running` counts what is not done.
export function dockItems(work, kipName = 'Kip', now = Date.now() / 1000, limit = 6) {
  const groups = work?.groups || {};
  const status = { working: 'working', needs_input: 'needs', ready_for_review: 'done', failed: 'done' };
  const items = Object.entries(status).flatMap(([group, state]) => (groups[group] || []).map(task => ({ task, state })))
    .filter(({ task }) => task && task.id)
    .sort((a, b) => (Number(b.task.updated_at) || 0) - (Number(a.task.updated_at) || 0))
    .slice(0, limit)
    .map(({ task, state }) => {
      const who = String(task.bot_name || task.assignee_name || task.delegated_to_name || '').trim() || kipName;
      const minutes = Math.max(1, Math.round((now - (Number(task.created_at) || now)) / 60));
      const tail = state === 'needs' ? 'Needs you' : state === 'done' ? (task.state === 'failed' ? 'Failed' : 'Done') : `${minutes < 60 ? minutes + ' min' : Math.floor(minutes / 60) + ' h'}`;
      return { id: task.id, title: String(task.title || 'A piece of work'), who, status: state, tail, bot: who !== kipName };
    });
  return { items, running: items.filter(item => item.status !== 'done').length };
}

// Today's New reminder card: the day chip's choices (today and the next six days), its repeat chip, and the server's "when".
export const REPEAT_LABELS = { none: 'Never repeats', daily: 'Every day', weekdays: 'Weekdays', weekly: 'Every week' };
export function dayChoices(now = Date.now() / 1000) {
  const base = new Date(now * 1000);
  return Array.from({ length: 7 }, (_, offset) => {
    const day = new Date(base.getFullYear(), base.getMonth(), base.getDate() + offset);
    return { offset, label: offset === 0 ? 'Today' : offset === 1 ? 'Tomorrow' : day.toLocaleDateString([], { weekday: 'long' }) };
  });
}
// "2026-12-18 15:00", local time, as ReminderBody.when takes it. time: "HH:MM".
export function reminderWhen(offset, time, now = Date.now() / 1000) {
  const base = new Date(now * 1000), day = new Date(base.getFullYear(), base.getMonth(), base.getDate() + (Number(offset) || 0));
  const [hh, mm] = String(time || '').split(':').map(Number);
  if (!Number.isInteger(hh) || !Number.isInteger(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) return '';
  const p = n => String(n).padStart(2, '0');
  return `${day.getFullYear()}-${p(day.getMonth() + 1)}-${p(day.getDate())} ${p(hh)}:${p(mm)}`;
}
// The next whole hour from now, "HH:00": the time a new reminder starts at.
export function nextHour(now = Date.now() / 1000) {
  const at = new Date(now * 1000);
  return `${String((at.getHours() + 1) % 24).padStart(2, '0')}:00`;
}
// A row's main button on Today: the first action the server gave it, as the board names it.
export function rowAction(row) {
  const action = (row?.actions || []).find(a => a && ['draft', 'open_url', 'open_thread'].includes(a.kind));
  if (!action) return null;
  return { ...action, label: action.kind === 'open_url' && /join/i.test(action.label || '') ? 'Join' : action.label || 'Open' };
}

// Under More: Tasks (Open with its state, Done today, then older done) and Make (kind and date), and the Inbox's filters.
const clockOf = at => { const d = new Date(at * 1000); return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`; };
function dayLabel(at, now) {
  const day = d => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const gap = Math.round((day(new Date(now * 1000)) - day(new Date(at * 1000))) / 86400000);
  if (gap <= 0) return `today ${clockOf(at)}`;
  if (gap === 1) return 'yesterday';
  if (gap < 7) return new Date(at * 1000).toLocaleDateString('en-GB', { weekday: 'long' });
  return new Date(at * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' });
}
const OPEN_STATES = { ready_for_review: ['Ready for review', 'gold'], needs_input: ['Needs input', 'gold'], working: ['Working', ''], failed: ['Failed', 'danger'] };
export function taskRows(work, kipName = 'Kip', now = Date.now() / 1000) {
  const groups = work?.groups || {};
  const who = task => String(task.bot_name || task.assignee_name || task.delegated_to_name || '').trim() || kipName;
  const span = task => { const m = Math.max(1, Math.round((now - (Number(task.created_at) || now)) / 60)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h`; };
  const open = Object.entries(OPEN_STATES).flatMap(([group, [state, tone]]) => (groups[group] || []).filter(t => t?.id).map(task => ({
    id: task.id, title: String(task.title || 'A piece of work'), detail: `${who(task)} · ${span(task)}`, state, tone, bot: who(task) !== kipName })));
  const start = new Date(now * 1000); start.setHours(0, 0, 0, 0);
  const resolved = (groups.resolved || []).filter(t => t?.id).sort((a, b) => (Number(b.updated_at) || 0) - (Number(a.updated_at) || 0))
    .map(task => ({ id: task.id, title: String(task.title || 'A piece of work'), at: Number(task.updated_at) || 0, who: who(task) }));
  const row = task => ({ id: task.id, title: task.title, detail: `${task.who} · ${task.at >= start.getTime() / 1000 ? clockOf(task.at) : dayLabel(task.at, now)}` });
  return { open, done: resolved.filter(t => t.at >= start.getTime() / 1000).map(row), older: resolved.filter(t => t.at < start.getTime() / 1000).map(row) };
}
const MAKE_KINDS = { design: 'Design', slides: 'Slides', website: 'Website', files: 'File', document: 'Document', image: 'Image', table: 'Table', mail: 'Draft mail' };
export function makeRows(data, now = Date.now() / 1000) {
  return (data?.items || []).filter(item => item?.id).map(item => ({ id: item.id, kind: item.kind, title: String(item.title || 'Untitled'),
    detail: [MAKE_KINDS[item.kind] || 'File', item.updated_at ? dayLabel(Number(item.updated_at), now) : ''].filter(Boolean).join(' · '), open: item.open || null }));
}
export const NOTICE_FILTERS = [['all', 'All'], ['needs', 'Needs you'], ['reminders', 'Reminders'], ['ideas', 'Ideas']];
