// The room's Work card, as plain data (no DOM): words for a card's state, who must act, the cost line, due time and
// the compare pair of a file's revisions. Read by botsRoomWork.js and by scripts/test_bots_room_work_model.cjs.

// -- A bot's profile card (host features bot_profile_v2, bot_outward_switches) ---------------------------------------
export function spendLine(spend) {
  if (!spend || spend.cost_usd == null) return 'No spend recorded this month';
  return `$${Number(spend.cost_usd).toFixed(2)} this month${spend.floor ? ' or more' : ''}`;
}
export function verifiedLine(last, now = Date.now() / 1000) {
  if (!last) return 'Nothing verified yet';
  const days = last.at ? Math.max(0, Math.floor((now - last.at) / 86400)) : null;
  const when = days == null ? '' : days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
  return [last.title || 'A result', last.verified_by === 'reviewer' ? 'checked by a teammate' : 'approved by you', when].filter(Boolean).join(' · ');
}
// Archived rows: "Archived Dec 3 · 4 chats · 2 routines" (a count of 0 is left out).
export function archivedLine(base, counts) {
  if (!counts) return base;
  const part = (n, one, many) => (n ? `${n} ${n === 1 ? one : many}` : '');
  return [base, part(counts.conversations, 'chat', 'chats'), part(counts.routines, 'routine', 'routines'), part(counts.rooms, 'room', 'rooms')].filter(Boolean).join(' · ');
}

export const STATE_WORD = { proposed: 'Proposed', ready: 'Ready', working: 'Working', review: 'Review', accepted: 'Accepted',
  blocked: 'Blocked', cancelled: 'Stopped', failed: 'Failed' };

// Who has to act on a blocked card, in a short plain phrase. `nameOf` turns a bot id into a name.
export function partyWord(party, nameOf = id => id) {
  if (!party || party.kind === 'person') return 'You';
  return party.bot_id ? nameOf(party.bot_id) : 'A teammate';
}

// "Blocked · You · Which venue?" for a blocked assignment; '' for any other.
export function blockedLine(assignment, nameOf) {
  const b = assignment?.blocked;
  if (!b) return '';
  return [partyWord(b.party, nameOf), b.reason].filter(Boolean).join(' · ');
}

export function costLine(cost) {
  if (!cost || cost.ceiling_usd == null) return '';
  const spent = Number(cost.spent_usd || 0).toFixed(2), cap = Number(cost.ceiling_usd).toFixed(2);
  return `$${spent} of $${cap}${cost.floor ? ' or more' : ''}`;
}

export function dueLine(dueAt, now = Date.now() / 1000) {
  if (!dueAt) return '';
  const date = new Date(dueAt * 1000);
  const late = dueAt < now;
  const day = date.toLocaleDateString([], { month: 'short', day: 'numeric' });
  return late ? `Was due ${day}` : `Due ${day}`;
}

// What the person can do with one assignment, in the order the card draws them.
export function actions(assignment) {
  const out = [];
  const state = assignment?.state;
  if (state === 'review') out.push('approve', 'notes', 'decline');
  if (assignment?.options?.reassign && state !== 'accepted') out.push('reassign');
  if (assignment?.options?.finish_partial) out.push('finish_partial');
  return out;
}

// Who can take a job over, for the Reassign menu: a name and one word or reason. One that cannot take it has no id.
export function takers(candidates) {
  const rows = (candidates || []).map(c => ({ id: c.state === 'restricted' || c.reason ? null : c.bot_id, name: c.name || 'A bot',
    word: c.reason || (c.state === 'working' ? 'Working' : 'Available') }));
  return rows.length ? rows : [{ id: null, name: 'No other bot', word: '' }];
}

// The two newest revisions of a file, older first, for a side-by-side compare; null with fewer than two.
export function comparePair(file) {
  const revisions = file?.revisions || [];
  if (revisions.length < 2) return null;
  return [revisions[revisions.length - 2], revisions[revisions.length - 1]];
}

// One line per receipt: "Brief changed: date, venue · 2 sent back · 3 kept".
export function receiptLine(receipt) {
  const parts = [`Brief changed: ${(receipt.changed || []).join(', ') || 'nothing'}`];
  if ((receipt.invalidated || []).length) parts.push(`${receipt.invalidated.length} sent back`);
  if ((receipt.kept || []).length) parts.push(`${receipt.kept.length} kept`);
  return parts.join(' · ');
}

// The room's catch-up as rows: one per thread with its announcements (a decision, failure or completion each).
export function catchUpRows(catchUp, nameOf = id => id) {
  return (catchUp?.threads || []).map(thread => ({
    threadId: thread.thread_id, title: thread.title || thread.goal || 'Conversation', count: thread.count,
    lines: (thread.announcements || []).map(a => `${nameOf(a.bot_id)} · ${a.title || 'A result'}${a.outcome ? ` · ${a.outcome}` : ''}`),
    latest: thread.latest?.preview || '' }));
}

// What a change to a bot reaches: "2 jobs · 1 routine".
export function reachLine(reach) {
  const part = (n, one, many) => (n ? `${n} ${n === 1 ? one : many}` : '');
  const bits = [part((reach.jobs || []).length, 'job', 'jobs'), part((reach.routines || []).length, 'routine', 'routines'), part((reach.rooms || []).length, 'room', 'rooms')].filter(Boolean);
  return bits.length ? bits.join(' · ') : 'Nothing running';
}
// The {slots} a routine's instructions ask samples for.
export const slotsOf = prompt => [...new Set([...String(prompt || '').matchAll(/\{([a-z_][a-z0-9_]*)\}/gi)].map(m => m[1]))];
