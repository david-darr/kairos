// Archived chats: the words and the pure rules (chatArchive.js, chatArchiveCard.js draw them). No page, no reads;
// scripts/test_chat_archive_words.cjs.
export const chats = n => `${n} chat${n === 1 ? '' : 's'}`;
export const shortDate = (seconds, now = new Date()) => { const d = new Date(seconds * 1000);
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) }); };
export const longDate = (seconds, now = new Date()) => { const d = new Date(seconds * 1000);
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) }); };
export const monthLabel = (seconds, now = new Date()) => { const d = new Date(seconds * 1000);
  return d.toLocaleDateString('en-GB', { month: 'long', ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) }); };
/** "weekdays at 8:00" as a row says it: "weekdays 8:00". */
export const scheduleShort = words => String(words || '').replace(' at ', ' ');

/** What an archive answered, in one line. */
export function archivedLine(result) {
  const gone = result?.archived || [], waiting = result?.waiting || [], left = (result?.skipped || []).filter(s => s.why !== 'already');
  const total = gone.reduce((n, item) => n + 1 + (item.with || 0), 0);
  if (!gone.length && waiting.length === 1 && !left.length) return waiting[0].why === 'needs_you' ? `“${waiting[0].title}” needs you first, then it archives.` : `“${waiting[0].title}” archives when its reply ends.`;
  const parts = [];
  if (gone.length === 1) {
    parts.push(`Archived “${gone[0].title}”${gone[0].with ? ` and ${chats(gone[0].with)}` : ''}`);
    if (gone[0].schedule) parts.push(`It still runs ${gone[0].schedule}`);
  } else if (gone.length) {
    parts.push(`Archived ${chats(total)}`);
    const plans = gone.filter(item => item.schedule).length;
    if (plans) parts.push(plans === 1 ? '1 still runs on its schedule' : `${plans} still run on their schedules`);
  }
  if (waiting.length) parts.push(gone.length ? (waiting.length === 1 ? '1 goes when its reply ends' : `${waiting.length} go when their replies end`) : `${chats(waiting.length)} archive when their replies end`);
  if (left.length) parts.push(gone.length || waiting.length ? `${left.length} ${left.length === 1 ? 'was' : 'were'} left alone` : 'Nothing was archived');
  return parts.length > 1 ? parts.map(p => `${p}.`).join(' ') : parts[0] || 'Nothing was archived';
}
export function restoredLine(result) {
  const back = result?.restored || [];
  if (back.length !== 1) return `${chats(back.reduce((n, item) => n + 1 + (item.with || 0), 0))} are back.`;
  const one = back[0];
  return `“${one.title}” ${one.with ? `and ${chats(one.with)} are` : 'is'} back in ${one.project || 'Chats'}.`;
}
/** The list's months, newest first: [{label, items}]. */
export function archiveMonths(items, now = new Date()) {
  const out = [];
  for (const item of items) {
    const label = monthLabel(item.archived_at, now);
    if (out.at(-1)?.label !== label) out.push({ label, items: [] });
    out.at(-1).items.push(item);
  }
  return out;
}
export const archivedDetail = item => [item.project || 'No project', item.bot?.name, item.schedule ? `still runs ${scheduleShort(item.schedule)}` : item.with ? `with ${chats(item.with)}` : ''].filter(Boolean).join(' · ');

// -- the card in a conversation (chatArchiveCard.js) --
/** The rows by project, in the list's own order, No project last. Pure. */
export function archiveGroups(items) {
  const groups = new Map();
  for (const item of items || []) {
    const key = item.project_id || '';
    if (!groups.has(key)) groups.set(key, { id: key, name: item.project || 'No project', items: [] });
    groups.get(key).items.push(item);
  }
  return [...groups.values()].sort((a, b) => Number(!a.id) - Number(!b.id));
}

/** The card's title, second line, notes and buttons for a batch's view. `left`: the ids unticked here. Pure. */
export function archiveCardModel(view, left = new Set()) {
  if (!view || view.state === 'gone') return { state: 'gone', icon: 'clock', title: 'This list is no longer open', sub: 'Ask again for a fresh one', notes: [] };
  const all = view.items.length;
  if (view.state === 'preview') {
    const chosen = view.items.filter(item => !left.has(item.id));
    const working = chosen.filter(item => item.working).length, plans = chosen.filter(item => item.schedule).length;
    return { state: 'preview', icon: 'archive', title: `Archive ${chats(chosen.length)}?`, sub: chosen.length < all ? `${all - chosen.length} of ${all} left out` : view.reason, chosen: chosen.length,
      notes: [working ? { icon: 'clock', text: working === 1 ? '1 is still working. It goes when its reply ends.' : `${working} are still working. They go when their replies end.` } : null,
        plans ? { icon: 'calendar', text: plans === 1 ? '1 has a schedule. It keeps running.' : `${plans} have a schedule. The schedules keep running.` } : null,
        view.left ? { icon: 'archive', text: `${view.left} more ${view.left === 1 ? 'fits' : 'fit'}. Ask again after this one.` } : null].filter(Boolean) };
  }
  if (view.state === 'cancelled') return { state: 'cancelled', icon: 'close', title: 'Not archived', sub: 'Nothing changed', notes: [] };
  if (view.state === 'undone') {
    const missing = view.missing || [], total = (view.back || 0) + missing.length;
    return missing.length
      ? { state: 'undone', icon: 'back', title: `${view.back} of ${total} are back`, sub: missing.length === 1 ? `${missing[0].title} was deleted since` : `${missing.length} were deleted since`, notes: [] }
      : { state: 'undone', icon: 'back', title: total === 1 ? 'It is back' : `All ${total} are back`, sub: total === 1 ? 'Where it was before' : 'Where they were before', notes: [] };
  }
  const problems = view.problems || [], goes = view.waiting ? (view.waiting === 1 ? '1 goes when its reply ends' : `${view.waiting} go when their replies end`) : '';
  const title = problems.length ? `Archived ${view.done} of ${view.asked}` : `${view.at_full && view.by ? `${view.by} archived` : 'Archived'} ${chats(view.done)}`;
  return { state: 'applied', icon: 'check', title, sub: problems.length ? `${problems.length} ${problems.length === 1 ? 'was' : 'were'} left alone` : goes || (view.at_full ? view.reason : ''),
    notes: problems.map(p => ({ icon: /deleted/.test(p.why) ? 'trash' : /archived/.test(p.why) ? 'archive' : 'chat', text: `${p.title}: ${p.why}` })), undo: view.done > 0 };
}
