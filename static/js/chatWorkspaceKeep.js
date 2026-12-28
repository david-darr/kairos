// What the Workspace keeps of an open file while files are written around it, and while the card is away (Session was
// opened, another chat, Close): the unsaved text, the selected lines and the scroll place. Pure; chatWorkspacePane.js
// uses it. Test: scripts/test_gate_05_page.cjs.

const lineStarts = text => { const out = [0]; for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n', at + 1)) out.push(at + 1); return out; };
const lineOf = (starts, offset) => { let low = 0, high = starts.length - 1; while (low < high) { const mid = (low + high + 1) >> 1; if (starts[mid] <= offset) low = mid; else high = mid - 1; } return low; };

/**
 * Where a selection goes when the text it was made in changed: { anchor, head } in the new text. Text before the first
 * change and after the last one moves with it; the same selected text, found once, is followed; else the same line numbers.
 */
export function carrySelection(before, after, { anchor = 0, head = 0 } = {}) {
  const inside = (at, text) => Math.max(0, Math.min(at, text.length));
  if (before === after) return { anchor: inside(anchor, after), head: inside(head, after) };
  const from = Math.min(anchor, head), to = Math.max(anchor, head), most = Math.min(before.length, after.length);
  let start = 0, end = 0;
  while (start < most && before[start] === after[start]) start++;
  while (end < most - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
  const shift = after.length - before.length, moved = by => ({ anchor: anchor + by, head: head + by });
  if (to <= start) return moved(0);
  if (from >= before.length - end) return moved(shift);
  const words = before.slice(from, to), found = words ? after.indexOf(words) : -1;
  if (found >= 0 && after.indexOf(words, found + 1) < 0) return moved(found - from);
  const old = lineStarts(before), now = lineStarts(after);
  const place = at => {
    const line = lineOf(old, at), next = Math.min(line, now.length - 1);
    const last = next + 1 < now.length ? now[next + 1] - 1 : after.length;
    return Math.min(now[next] + (at - old[line]), last);
  };
  return { anchor: place(anchor), head: place(head) };
}

/** The text and selection an editor opens with: a tab's unsaved text as it was, else the file's, the selection carried over. */
export function openWith(tab, content) {
  const held = tab.hold;
  if (!held) return { doc: content, selection: null };
  if (tab.dirty) return { doc: held.text, selection: carrySelection(held.text, held.text, held) };
  // The editor counts every line end as one character.
  return { doc: content, selection: carrySelection(held.text, content.replace(/\r\n?/g, '\n'), held) };
}

/** Whether a file read again is what is on screen (its text, its range and this chat's marks), so the editor can stay. */
export const sameFile = (a, b) => !!a && !!b && a.content === b.content && a.range?.start === b.range?.start && a.range?.end === b.range?.end
  && String(a.added_lines) === String(b.added_lines) && JSON.stringify(a.removed_lines) === JSON.stringify(b.removed_lines);

/** One tab as it is remembered after the card went. `entry` is what was read of its file: kept only under unsaved text, whose save is checked against that version. */
export function keepTab(tab, entry) {
  const { root, folder = '', away = false, path, view, scroll = 0, dirty = false, hold = null } = tab;
  const picked = hold && (hold.anchor || hold.head);
  return { root, folder, away, path, view, scroll, dirty: !!(dirty && hold), hold: dirty || picked ? hold : null, entry: dirty && hold ? entry : null };
}

/**
 * Where open tabs belong among the folders the chat shows now: [{ tab, root, away }], a tab that belongs nowhere left out.
 * A root's id says what it is to the chat ("folder", "vault"), not which folder, so a tab goes by the path it was read
 * from. Unsaved text whose folder is not shown any more is `away`: kept under an id of its own, never under another
 * folder's file. A root missing from the list is left alone while the card is open (its files may still be read).
 */
export function placeTabs(tabs, roots, { reopened = false } = {}) {
  const out = [];
  for (const tab of tabs) {
    const listed = roots.find(item => item.id === tab.root);
    const home = listed && (!tab.folder || !listed.path || listed.path === tab.folder) ? listed : tab.folder ? roots.find(item => item.path === tab.folder) : null;
    if (home) out.push({ tab, root: home.id, away: false });
    else if (!listed && !reopened) out.push({ tab, root: tab.root, away: !!tab.away });
    else if (tab.dirty) out.push({ tab, root: `away ${encodeURIComponent(tab.folder || tab.root)}`, away: true });
  }
  return out;
}
