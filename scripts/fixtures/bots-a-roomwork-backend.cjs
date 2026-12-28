// (Named bots-a-… so it sorts before bots-core, which would otherwise answer /api/agents/archived-counts as an agent id.)
// Fixture lane for the room's Work card (scripts/bots-roomwork-checks.cjs): the feature read, GET /api/bot-rooms/{id}/work
// and the actions it posts, in the shapes of routes/bot_gaps_routes.py and services/bot_room_work.py. It answers only while a
// check has put a lane in state.botsRoomWork ({ view, calls: [] }); otherwise every route falls through. Each action is
// written to `calls` so a check can assert what the card sent.
module.exports = ({ state }) => {
  const lane = () => state.botsRoomWork;
  const FEATURES = ['bot_edit_impact', 'bot_voice_preview', 'routine_dry_run', 'removal_revokes_queued', 'bot_profile_v2', 'bot_outward_switches', 'bots_archived_counts', 'bots_room_work', 'card_state_flow', 'handoff_partial_finish', 'team_cost_ceiling', 'team_work_fields', 'room_private_takeover'];
  // No lane: what a bot with no history answers, for the features a new Kairos has on (demo/fixtures.js hostOn).
  const on = name => state.botsLive && state.hostOn?.(name) === true;
  // As services/bot_outward.py: on at Full and off below, until the person sets one.
  const OUTWARD = { post: 'Post publicly', spend: 'Spend money', delete: 'Delete for good' };
  const switches = id => { const full = (state.botsApprovals?.bots?.[id]?.mode || 'full') === 'full'; return { post: full, spend: full, delete: full, ...state.botsOutward?.[id] }; };
  const plain = route => {
    if (route === '/api/agents/archived-counts' && on('bots_archived_counts')) return { bots: [] };
    const card = on('bot_profile_v2') && route.match(/^\/api\/agents\/([^/]+)\/profile-card$/);
    if (card) return { bot_id: card[1], last_verified: null, voice: { id: null }, current_task: null, pending_decisions: 0, spend_this_month: { cost_usd: 0, runs: 0, floor: false },
      outward: Object.fromEntries(Object.entries(switches(card[1])).map(([key, on]) => [key, { label: OUTWARD[key], on }])), outward_enforced: on('bot_outward_switches') };
    const sw = on('bot_outward_switches') && route.match(/^\/api\/agents\/([^/]+)\/outward-switches$/);
    if (sw) return { switches: switches(sw[1]), chosen: Object.keys(state.botsOutward?.[sw[1]] || {}) };
    if (route === '/api/bot-assignments' && on('bots_redesign') && !state.botsDelegation?.assignments) return { assignments: [] };   // a room's lead asking who should take a job
    const room = on('bots_room_work') && route.match(/^\/api\/bot-rooms\/([^/]+)\/work$/);
    if (room) return { room_id: room[1], jobs: [], takeover: { active: !!state.botsRooms?.takeover?.[room[1]], held_by_takeover: [], since: null }, quiet: null, unread: 0 };
    if (on('room_catch_up') && /^\/api\/bot-rooms\/[^/]+\/catch-up$/.test(route)) return { threads: [], messages: [], work: [] };
    return undefined;
  };
  return {
    read(route) {
      if (!lane()) return plain(route);
      if (route === '/api/bot-pulse/features') return { bots_redesign: true, ...Object.fromEntries(FEATURES.map(name => [name, true])) };
      if (route === '/api/agents/archived-counts') return { bots: lane().archived || [] };
      const card = route.match(/^\/api\/agents\/([^/]+)\/profile-card$/);
      if (card && lane().profile) return structuredClone(lane().profile);
      if (lane().profile && /^\/api\/agents\/[^/]+\/outward-switches$/.test(route)) return { switches: Object.fromEntries(Object.entries(lane().profile.outward).map(([key, sw]) => [key, sw.on])), chosen: [] };
      if (/^\/api\/bot-rooms\/[^/]+\/work$/.test(route)) return structuredClone(lane().view);
      if (/^\/api\/bot-rooms\/[^/]+\/catch-up$/.test(route)) return lane().catchUp || { threads: [], messages: [], work: [] };
      if (/^\/api\/bot-assignments\/[^/]+\/candidates$/.test(route)) return { candidates: lane().candidates || [] };
      return plain(route);
    },
    mutate(route, method, body) {
      const set = !lane() && on('bot_outward_switches') && method === 'PUT' && route.match(/^\/api\/agents\/([^/]+)\/outward-switches$/);
      if (set) { const all = (state.botsOutward ||= {}); all[set[1]] = { ...all[set[1]], ...body }; return { switches: switches(set[1]), chosen: Object.keys(all[set[1]]) }; }
      const taken = !lane() && on('room_private_takeover') && route.match(/^\/api\/bot-rooms\/([^/]+)\/takeover$/);
      if (taken && state.botsRooms) { (state.botsRooms.takeover ||= {})[taken[1]] = method === 'POST'; return { ok: true }; }
      if (!lane()) return on('bot_edit_impact') && /^\/api\/agents\/[^/]+\/edit-impact$/.test(route) && method === 'POST' ? { changes: [], jobs: [], routines: [], rooms: [], needs_care: false } : undefined;
      const sw = route.match(/^\/api\/agents\/([^/]+)\/outward-switches$/);
      if (sw && method === 'PUT') {
        lane().calls.push({ route, method, body });
        for (const [key, on] of Object.entries(body)) if (lane().profile?.outward[key]) lane().profile.outward[key].on = on;
        return { switches: body };
      }
      if (/^\/api\/agents\/[^/]+\/edit-impact$/.test(route) && method === 'POST') return { changes: body?.changes?.section ? [{ field: 'section' }] : [], jobs: [{}, {}], routines: [{}], rooms: [], needs_care: false };
      const hit = route.match(/^\/api\/(bot-assignments|bot-rooms)\/([^/]+)\/(decline|review|reassign|finish-partial|cost-ceiling|takeover)$/);
      if (!hit) return undefined;
      lane().calls.push({ route, method, body });
      if (hit[3] === 'takeover') lane().view.takeover = { ...lane().view.takeover, active: method === 'POST' };
      return { ok: true };
    },
  };
};
