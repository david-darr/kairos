// Fixture lane for the 2.4.0 New bot page (scripts/bots-make24-checks.cjs): POST /api/agents/draft, a bot or a team drafted
// from one sentence (the shape asked of the backend session: {kind: 'bot', draft: {profile, routines, approval_mode}} or
// {kind: 'team', draft_id}), and GET /api/bot-lifecycle/team-drafts/{id} for the team's card. It answers only while a check
// has put drafts in state.botsMake24 ({ bot, team: {draft_id, team, bots, rooms} }); otherwise every route falls through.
module.exports = ({ state }) => {
  const lane = () => state.botsMake24;
  function read(route) {
    const m = route.match(/^\/api\/bot-lifecycle\/team-drafts\/([^/]+)$/);
    if (!m || lane()?.team?.draft_id !== m[1]) return undefined;
    return { ...structuredClone(lane().team), status: 'draft' };
  }
  function mutate(route, method, body) {
    if (route !== '/api/agents/draft' || method !== 'POST' || !lane()) return undefined;
    const text = String(body?.description || '');
    if (/team/i.test(text) && lane().team) return { kind: 'team', draft_id: lane().team.draft_id };
    if (lane().bot) return { kind: 'bot', draft: structuredClone(lane().bot) };
    return { _status: 422, detail: 'Nothing to draft' };
  }
  return {
    read(route) { return state.botsLive ? read(route) : undefined; },
    mutate(route, method, body) { return state.botsLive ? mutate(route, method, body) : undefined; },
  };
};
