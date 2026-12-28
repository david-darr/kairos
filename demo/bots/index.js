// The website demo's Kip and bots: the sample backends the UI checks use (scripts/fixtures/bots-*-backend.cjs), seeded
// with a short made-up story. scripts/build_site_demo.py bundles this into docs/demo/bots.js; demo/shim.js asks it first.
// Everything stays in the page: nothing here reaches a network or a model.
import { seed, REPLIES, filesOf } from './story.js';

const FACTORIES = [
  require('../../scripts/fixtures/bots-a-roomwork-backend.cjs'),   // first, as in the window checks: bots-core answers any /api/agents/<id>
  require('../../scripts/fixtures/bots-approvals-backend.cjs'),
  require('../../scripts/fixtures/bots-attention-backend.cjs'),
  require('../../scripts/fixtures/bots-automations-backend.cjs'),
  require('../../scripts/fixtures/bots-cards-backend.cjs'),
  require('../../scripts/fixtures/bots-chat-backend.cjs'),
  require('../../scripts/fixtures/bots-chief-backend.cjs'),
  require('../../scripts/fixtures/bots-connections-backend.cjs'),
  require('../../scripts/fixtures/bots-core-backend.cjs'),
  require('../../scripts/fixtures/bots-datapanel-backend.cjs'),
  require('../../scripts/fixtures/bots-delegation-backend.cjs'),
  require('../../scripts/fixtures/bots-events-backend.cjs'),
  require('../../scripts/fixtures/bots-fdbot-backend.cjs'),
  require('../../scripts/fixtures/bots-fdwork-backend.cjs'),
  require('../../scripts/fixtures/bots-frontdesk-backend.cjs'),
  require('../../scripts/fixtures/bots-grants-backend.cjs'),
  require('../../scripts/fixtures/bots-identity-backend.cjs'),
  require('../../scripts/fixtures/bots-lifecycle-backend.cjs'),
  require('../../scripts/fixtures/bots-make24-backend.cjs'),
  require('../../scripts/fixtures/bots-memory-backend.cjs'),
  require('../../scripts/fixtures/bots-memory-runtime-backend.cjs'),
  require('../../scripts/fixtures/bots-navigation-backend.cjs'),
  require('../../scripts/fixtures/bots-onboarding-backend.cjs'),
  require('../../scripts/fixtures/bots-room24-backend.cjs'),
  require('../../scripts/fixtures/bots-rooms-backend.cjs'),
  require('../../scripts/fixtures/bots-routines-backend.cjs'),
  require('../../scripts/fixtures/bots-runtime-backend.cjs'),
  require('../../scripts/fixtures/bots-skills-backend.cjs'),
  require('../../scripts/fixtures/bots-usage-backend.cjs'),
  require('../../scripts/fixtures/bots-widgets-backend.cjs'),
  require('../../scripts/fixtures/bots-workbench-backend.cjs'),
];
const chat = require('../../scripts/fixtures/bots-chat-backend.cjs');

window.kairosDemoBots = ({ state, data, live }) => {
  state.botsLive = true;
  const context = { state, data, now: Date.now() / 1000 };
  const backends = FACTORIES.map(factory => factory(context));
  const first = call => { for (const backend of backends) { const answer = call(backend); if (answer !== undefined) return answer; } return undefined; };
  const read = (route, query) => {
    const answer = first(backend => backend.read?.(route, query));
    const files = route.match(/^\/api\/bot-workbench\/([^/]+)\/files$/);
    if (files && answer && !answer._status) return { ...answer, recent: filesOf(files[1], context.now) };
    // Who is in a room, with their look, so a message carries its bot's own face.
    const dress = room => { for (const member of room?.members || []) { const bot = state.botsCore.agents.find(a => a.id === member.bot_id); if (bot) Object.assign(member, { avatar: bot.avatar, color: bot.color }); } };
    if (answer && route.startsWith('/api/bot-rooms')) [answer, answer.room, ...(Array.isArray(answer) ? answer : answer.rooms || [])].forEach(dress);
    // The sample conversations carry a model's label only; the demo names one of its own, so the button is not "Choose model".
    return answer && /^\/api\/bot-chat\/[^/]+\/state$/.test(route) && !answer._status
      ? { ...answer, model: { endpoint_id: 'm1', model: null, override: null, effort: null } } : answer;
  };
  const mutate = (route, method, body, query) => {
    const answer = first(backend => backend.mutate?.(route, method, body, query));
    // A room's bots answer the checks with "noted."; here they say what the page is.
    for (const list of Object.values(state.botsRooms?.messages || {})) for (const row of list) if (row.role === 'bot' && /noted\.$/.test(row.text)) row.text = REPLIES.other;
    return answer;
  };
  chat.hooks.live = {
    start(id, turnId, prompt) {
      const owner = state.botsCore?.threads.find(t => t.id === id)?.agent_id;
      live.start(id, turnId, prompt, state.botsCore.agents.find(a => a.id === owner)?.name || 'Chat', owner === state.botsFdBot?.bot_id ? REPLIES.kip : REPLIES.other,
        text => chat.latest.complete(id, 'done', text));
    },
    finish: live.finish,
    text: live.text,
  };
  seed({ state, read, mutate, chat: chat.latest, now: context.now });
  return { read, mutate };
};
