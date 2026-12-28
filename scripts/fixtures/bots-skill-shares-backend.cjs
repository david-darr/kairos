// A bot's shared skills (/api/bots/<id>/skill-shares) and its asks to share as Inbox rows, in memory, for the Electron
// checks. Follows services/bot_skill_shares.py (scripts/test_skill_shares.py holds the real ones). Nothing answers until a
// check seeds state.skillShares:
// { cards: { '<bot>/<name>': card }, requests: [{ id, bot_id, name, state, at, line, card, who, answered_at, answered_on, changed_at }],
//   fail: { stop, share, old, deny, undo, read: how many times } }
const ACTIONS = { ask: ['read', 'deny', 'share'], changed: ['read', 'deny'], gone: ['dismiss'], shared: ['undo'], 'not-shared': ['undo'], closed: [] };
const refuse = (status, detail) => ({ _status: status, detail });
const failing = (state, action) => { const fail = state.skillShares.fail || {}; if (!fail[action]) return false; fail[action] -= 1; return true; };

function skillRow(request, sender) {
  const { state } = request, open = ['ask', 'changed', 'gone'].includes(state), who = sender.name;
  const line = { ask: request.line || request.card?.description || '', changed: `${who} changed it. Read the new version first`, gone: `${who} no longer has this skill`,
    shared: `${request.who || 'Every new bot'} have it`, 'not-shared': `${who} won’t ask again about this version`, closed: '' }[state];
  return { id: `skill:${request.id}`, source_id: `skill:${request.id}`, kind: 'skill', sender, subject: `Share /${request.name} with every bot?`, snippet: line, body: line, at: request.at,
    status: open ? 'open' : 'resolved', done: false, read: false, bucket: open ? 'needs-you' : 'done', actions: ACTIONS[state], revision: `${request.id}:${state}:${request.version || 1}`,
    target: { tab: 'botsShell', agentId: request.bot_id }, questions: [], outcome_label: { shared: 'Shared', 'not-shared': 'Not shared' }[state] || null,
    skill: { request: request.id, bot_id: request.bot_id, name: request.name, state, sha256: 'a'.repeat(64), description: request.card?.description || '', outside: !!request.card?.outside,
      changed_at: request.changed_at || null, answered_at: request.answered_at || null, answered_on: request.answered_on || null } };
}

function answerSkill(state, id, body, sender) {
  const request = (state.skillShares?.requests || []).find(row => `skill:${row.id}` === id);
  if (!request) return refuse(404, 'Inbox item not found');
  const row = () => skillRow(request, sender(request.bot_id));
  if (row().revision !== body.expected_revision || !ACTIONS[request.state].includes(body.action)) return refuse(409, 'That request is no longer available. Reload and try again.');
  if (failing(state, body.action)) return refuse(503, 'Not saved.');
  if (body.action === 'read') { if (request.state === 'changed') { request.state = 'ask'; request.version = 2; } return { ok: true, result: request.state, row: row(), card: request.card }; }
  request.state = body.action === 'share' ? 'shared' : body.action === 'deny' ? 'not-shared' : body.action === 'dismiss' ? 'closed' : request.state === 'shared' ? 'not-shared' : 'ask';
  Object.assign(request, request.state === 'ask' ? { answered_at: null, answered_on: null } : { answered_at: Date.now() / 1000, answered_on: 'computer' });
  return { ok: true, result: request.state, row: row() };
}

module.exports = ({ state }) => {
  const found = route => { const m = route.match(/^\/api\/bots\/([^/]+)\/skill-shares\/([^/]+)(?:\/(stop|share|old))?$/); return m && { key: `${m[1]}/${m[2]}`, bot: m[1], name: m[2], action: m[3] }; };
  const on = () => state.botsLive && state.skillShares;
  return {
    read(route) {
      if (!on()) return undefined;
      const at = found(route);
      if (at) return state.skillShares.cards?.[at.key] || refuse(404, 'This bot no longer has this skill.');
      return undefined;
    },
    mutate(route, method) {
      const at = on() && method === 'POST' && found(route);
      if (!at) return undefined;
      const card = state.skillShares.cards?.[at.key], now = Date.now() / 1000;
      if (!card) return refuse(404, 'This bot no longer has this skill.');
      if (failing(state, at.action)) return refuse(503, 'Not saved.');
      if (at.action === 'stop') {
        Object.assign(card, { state: 'stopped', stopped_at: now, had: card.who, who: [], own: [], can_use_old: false, wont_share_again: true });
        for (const list of Object.values(state.botsAttention?.events || {})) for (const entry of list) if (entry.share?.name === at.name && entry.share.bot_id === at.bot) Object.assign(entry.share, { state: 'undone', undo: false, undone_at: now });
      } else if (at.action === 'share') Object.assign(card, { state: 'shared', shared_at: now, shared_by: 'person', stopped_at: null, updated_at: null, who: card.had || card.who, wont_share_again: false });
      else Object.assign(card, { can_use_old: false, went_back: true, updated_at: now });
      return card;
    },
  };
};
module.exports.skillRow = skillRow;
module.exports.answerSkill = answerSkill;
