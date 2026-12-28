// What a change in a bot's Settings reaches (host feature bot_edit_impact): the check behind the profile card's "A change
// reaches", run on the real change just before it is saved, wherever a bot is saved (withReach). Read only, and it never holds a
// save back: with the feature off, or if the check fails, the save goes as before and nothing is said.
import { api, toast } from './api.js';

const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The one line said after the save, or '' when the change reaches nothing. */
export function reachNotice(found) {
  if (!found?.changes?.length) return '';
  const parts = [[found.jobs, 'job'], [found.routines, 'routine'], [found.rooms, 'room']]
    .filter(([list]) => list?.length).map(([list, word]) => count(list.length, word));
  if (!parts.length) return '';
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0];
  return `Saved. This change reaches ${list}.${found.needs_care ? ' Check the work already running.' : ''}`;
}

export async function editImpact(agentId, changes) {
  const read = { cache: 'no-store', toast: false };
  try {
    const features = await api('/api/bot-pulse/features', read);
    if (!features?.bot_edit_impact) return null;
    return await api(`/api/agents/${encodeURIComponent(agentId)}/edit-impact`, { method: 'POST', body: JSON.stringify({ changes }), toast: false });
  } catch { return null; }
}

/** Save a change to a bot and say what it reached, after it is saved. Every PATCH of a bot goes through here. */
export async function withReach(agentId, changes, save, say = toast) {
  const line = reachNotice(await editImpact(agentId, changes));
  const saved = await save();
  if (line) say(line);
  return saved;
}

/** Several bots saved in one go: what they reached together, each job, routine and room counted once. */
export function joinReach(all) {
  const found = all.filter(one => one?.changes?.length);
  const each = key => [...new Map(found.flatMap(one => one[key] || []).map((item, at) => [item?.id ?? item?.assignment_id ?? at, item])).values()];
  return { changes: found.flatMap(one => one.changes), jobs: each('jobs'), routines: each('routines'), rooms: each('rooms'), needs_care: found.some(one => one.needs_care) };
}
