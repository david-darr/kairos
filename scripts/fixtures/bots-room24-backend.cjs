// Fixture lane for the 2.4.0 room as drawn (scripts/bots-room24-checks.cjs): a team's memory,
// GET /api/bot-departments/{id}/memory and POST .../memory/{entry}/accept|skip, in the shapes of
// routes/bot_department_routes.py and services/bot_team_memory.py. It answers only while a check has put
// entries in state.botsRoom24 ({ memory: { <team id>: [entries] } }); otherwise every route falls through.
module.exports = ({ state }) => {
  const lane = () => state.botsRoom24;
  const entries = id => lane()?.memory?.[id];
  function read(route) {
    const m = route.match(/^\/api\/bot-departments\/([^/]+)\/memory$/);
    if (!m || !entries(m[1])) return undefined;
    return { entries: entries(m[1]).map(e => ({ ...e })), max_prompt_bytes: 6000 };
  }
  function mutate(route, method) {
    const m = route.match(/^\/api\/bot-departments\/([^/]+)\/memory\/([^/]+)\/(accept|skip)$/);
    if (!m || method !== 'POST' || !entries(m[1])) return undefined;
    const entry = entries(m[1]).find(e => e.id === m[2]);
    if (!entry) return { _status: 404, detail: 'not found' };
    entry.status = m[3] === 'accept' ? 'accepted' : 'skipped';
    entry.revision = (entry.revision || 1) + 1;
    return { ...entry };
  }
  return {
    read(route) { return state.botsLive ? read(route) : undefined; },
    mutate(route, method) { return state.botsLive ? mutate(route, method) : undefined; },
  };
};
