// (Named bots-a-… so it sorts before bots-core, which would otherwise answer /api/agents/archived-counts as an agent id.)
// Fixture lane for the room's Work card (scripts/bots-roomwork-checks.cjs): the feature read, GET /api/bot-rooms/{id}/work
// and the actions it posts, in the shapes of routes/bot_gaps_routes.py and services/bot_room_work.py. It answers only while a
// check has put a lane in state.botsRoomWork ({ view, calls: [] }); otherwise every route falls through. Each action is
// written to `calls` so a check can assert what the card sent.
module.exports = ({ state }) => {
  const lane = () => state.botsRoomWork;
  const FEATURES = ['bot_edit_impact', 'bot_voice_preview', 'routine_dry_run', 'removal_revokes_queued', 'bot_profile_v2', 'bot_outward_switches', 'bots_archived_counts', 'bots_room_work', 'card_state_flow', 'handoff_partial_finish', 'team_cost_ceiling', 'team_work_fields', 'room_private_takeover'];
  return {
    read(route) {
      if (!lane()) return undefined;
      if (route === '/api/bot-pulse/features') return { bots_redesign: true, ...Object.fromEntries(FEATURES.map(name => [name, true])) };
      if (route === '/api/agents/archived-counts') return { bots: lane().archived || [] };
      const card = route.match(/^\/api\/agents\/([^/]+)\/profile-card$/);
      if (card && lane().profile) return structuredClone(lane().profile);
      if (/^\/api\/bot-rooms\/[^/]+\/work$/.test(route)) return structuredClone(lane().view);
      if (/^\/api\/bot-rooms\/[^/]+\/catch-up$/.test(route)) return lane().catchUp || { threads: [], messages: [], work: [] };
      if (/^\/api\/bot-assignments\/[^/]+\/candidates$/.test(route)) return { candidates: lane().candidates || [] };
      return undefined;
    },
    mutate(route, method, body) {
      if (!lane()) return undefined;
      const sw = route.match(/^\/api\/agents\/([^/]+)\/outward-switches$/);
      if (sw && method === 'PUT') {
        lane().calls.push({ route, method, body });
        for (const [key, on] of Object.entries(body)) if (lane().profile?.outward[key]) lane().profile.outward[key].on = on;
        return { switches: body };
      }
      if (/^\/api\/agents\/[^/]+\/edit-impact$/.test(route) && method === 'POST') return { changes: [], jobs: [{}, {}], routines: [{}], rooms: [], needs_care: false };
      const hit = route.match(/^\/api\/(bot-assignments|bot-rooms)\/([^/]+)\/(decline|review|reassign|finish-partial|cost-ceiling|takeover)$/);
      if (!hit) return undefined;
      lane().calls.push({ route, method, body });
      if (hit[3] === 'takeover') lane().view.takeover = { ...lane().view.takeover, active: method === 'POST' };
      return { ok: true };
    },
  };
};
