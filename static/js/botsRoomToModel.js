// Who a team room message goes to (Bots spec, 2.4.0 step A: "Under it on the left, 'To Nora': who gets the message. It is
// the lead unless you pick or @mention someone."). Pure, so scripts/test_bots_room_to.cjs runs it in Node. It mirrors the
// server's choice (services/bot_room_turns.py _choose, services/bot_room_holds.py find_mentions): @everyone or @all, then
// @mentioned members in the order they appear, then the room's default responder. Quoted lines and code are not mentions.

const FENCE = /```[\s\S]*?(```|$)/g, INLINE = /`[^`\n]*`/g, QUOTE = /^[ \t]*>.*$/gm;
const stripIgnored = text => String(text || '').replace(FENCE, ' ').replace(QUOTE, ' ').replace(INLINE, ' ');
const slug = name => String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const tailOk = (text, end) => end >= text.length || !/[\p{L}\p{N}_-]/u.test(text[end]);
const beforeOk = (text, at) => at === 0 || !/[\p{L}\p{N}_.]/u.test(text[at - 1]);  // "a@b.c" is an address

function candidates(members) {
  const found = [];
  for (const m of members || []) {
    const name = String(m.name || '').toLowerCase().trim();
    for (const spelling of new Set([name, slug(name), name.replace(/ /g, ''), String(m.bot_id || '').toLowerCase()])) {
      if (spelling) found.push([spelling, m.bot_id]);
    }
  }
  return found.sort((a, b) => b[0].length - a[0].length);  // "@Scout Two" beats "@Scout"
}

// { ids: [bot ids in order], everyone: bool }
export function findMentions(text, members) {
  const lower = stripIgnored(text).toLowerCase(), list = candidates(members), ids = [];
  let everyone = false, index = 0;
  for (;;) {
    const at = lower.indexOf('@', index);
    if (at < 0) break;
    index = at + 1;
    if (!beforeOk(lower, at)) continue;
    const rest = lower.slice(at + 1);
    const word = ['everyone', 'all'].find(w => rest.startsWith(w) && tailOk(lower, at + 1 + w.length));
    if (word) { everyone = true; index = at + 1 + word.length; continue; }
    if (rest.startsWith('you') && tailOk(lower, at + 4)) { index = at + 4; continue; }
    const hit = list.find(([spelling]) => rest.startsWith(spelling) && tailOk(lower, at + 1 + spelling.length));
    if (hit) { if (!ids.includes(hit[1])) ids.push(hit[1]); index = at + 1 + hit[0].length; }
  }
  return { ids, everyone };
}

const names = list => list.length <= 2 ? list.join(' and ') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;

// The chip's words and who it names: { label, ids, how } where how is 'mention', 'everyone', 'lead', 'auto' or 'none'.
export function recipient(text, room) {
  const members = room?.members || [];
  const nameOf = id => members.find(m => m.bot_id === id)?.name || 'a bot';
  const found = findMentions(text, members);
  if (found.everyone) return { label: 'To everyone', ids: members.map(m => m.bot_id), how: 'everyone' };
  if (found.ids.length) return { label: `To ${names(found.ids.map(nameOf))}`, ids: found.ids, how: 'mention' };
  const responder = room?.default_responder || { kind: 'mentions' };
  if (responder.kind === 'member' && members.some(m => m.bot_id === responder.bot_id)) {
    return { label: `To ${nameOf(responder.bot_id)}`, ids: [responder.bot_id], how: 'lead' };
  }
  if (responder.kind === 'everyone') return { label: 'To everyone', ids: members.map(m => m.bot_id), how: 'everyone' };
  if (responder.kind === 'auto') return { label: 'To whoever fits', ids: [], how: 'auto' };
  return { label: 'To no one yet', ids: [], how: 'none' };  // a room where only mentioned bots answer
}

// A pick from the chip's menu: the draft starts with that one @mention (replacing a mention already leading it).
// `who` is a member, or 'everyone'.
export function addressTo(text, who, members = []) {
  const body = String(text || '');
  const list = candidates(members).map(([s]) => s).concat(['everyone', 'all']);
  const lower = body.toLowerCase();
  let rest = body;
  if (lower.startsWith('@')) {
    const lead = list.find(s => lower.slice(1).startsWith(s) && tailOk(lower, 1 + s.length));
    if (lead) rest = body.slice(1 + lead.length).replace(/^[\s,:]+/, '');
  }
  const handle = who === 'everyone' ? 'everyone' : String(who?.name || '').replace(/\s+/g, ' ').trim();
  return `@${handle} ${rest}`;
}
