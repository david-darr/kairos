// A bot picks its model for each job (routes/bot_model_routes.py), in memory, for scripts/bots-models-checks.cjs. Answers only while
// a check has set state.botsModels = { bots: { id: { on, models, connected } }, accounts, holds, chats, runs, failNext, log }.
// The rules follow services/bot_model_choice.py: the default is first and cannot be removed, nothing twice, the last answer is the view.
const WHY = { signed_out: 'Signed out', limit: 'At its limit', not_running: 'Not running', unreachable: 'Did not answer', removed: 'Connection removed' };
const refuse = (status, detail) => ({ _status: status, detail });

module.exports = ({ state, now }) => {
  const routines = require('./bots-routines-backend.cjs')({ state, now });
  const root = () => state.botsModels;
  // As services/bot_outward.py: on at Full and off below, until the person sets one.
  const switches = bot => { const full = (state.botsApprovals?.bots[bot.id]?.mode || 'full') === 'full'; return { post: full, spend: full, delete: full, ...bot.outward_switches }; };
  const outward = bot => ({ switches: switches(bot), chosen: Object.keys(bot.outward_switches || {}) });
  const view = id => {
    const bot = root().bots[id];
    if (!bot) return { bot_id: id, offered: false, on: false, default: null, models: [], usable: 0, connected: true, max: 12 };
    const models = bot.models.map((m, at) => ({ ok: true, why: null, until: null, ...m, default: at === 0, why_text: WHY[m.why] || '' }));
    return { bot_id: id, offered: true, on: bot.on, default: models[0] || null, models, usable: models.filter(m => m.ok).length, connected: bot.connected !== false, max: 12 };
  };
  const all = () => root().accounts.flatMap(a => a.models.map(m => ({ ...m, account: a.account })));
  return {
    read(route) {
      // Access always asks: outside this check no bot is offered the choice, and the page stays as it was.
      if (!root()) return /^\/api\/bots\/[^/]+\/models$/.test(route) ? { offered: false, on: false, default: null, models: [], usable: 0, connected: true, max: 12 } : undefined;
      let m;
      if ((m = route.match(/^\/api\/agents\/([^/]+)\/profile-card$/)) && state.hostOn('bot_profile_v2')) {
        const bot = state.botsCore.agents.find(a => a.id === m[1]), on = switches(bot);
        return { bot_id: bot.id, name: bot.name, role: bot.role, last_verified: null, voice: { id: null }, current_task: null, pending_decisions: 0, spend_this_month: { cost_usd: 3.2, runs: 9, floor: false },
          outward: { post: { label: 'Post publicly', on: on.post }, spend: { label: 'Spend money', on: on.spend }, delete: { label: 'Delete for good', on: on.delete } }, outward_enforced: true };
      }
      if ((m = route.match(/^\/api\/agents\/([^/]+)\/outward-switches$/)) && state.hostOn('bot_outward_switches')) return outward(state.botsCore.agents.find(a => a.id === m[1]));
      if ((m = route.match(/^\/api\/bots\/([^/]+)\/models$/))) return view(m[1]);
      if ((m = route.match(/^\/api\/bots\/([^/]+)\/models\/addable$/))) {
        const listed = new Set(root().bots[m[1]].models.map(x => x.key));
        return { accounts: root().accounts.map(a => ({ ...a, models: a.models.map(x => ({ ...x, account: a.account, listed: listed.has(x.key) })) })) };
      }
      if (route === '/api/bot-automations') return { automations: routines.read('/api/bot-routines', {}).routines.map(routine => ({ kind: 'routine', id: routine.id, bot_id: routine.bot_id, name: routine.name, enabled: routine.enabled, state: routine.state, routine })) };
      if (route === '/api/bot-model-holds') return { holds: Object.values(root().holds || {}) };
      if ((m = route.match(/^\/api\/runs\/(.+)$/)) && root().runs?.[m[1]]) return root().runs[m[1]];
      if (route === '/api/model-sign-ins' && root().signIns) return { sign_ins: root().signIns };
      if (/^\/api\/model-sign-ins\/[^/]+\/[^/]+\/wait$/.test(route) && root().signIns) return { signed_in: root().signsIn !== false };
      return undefined;
    },
    mutate(route, method, body) {
      if (!root()) return undefined;
      let m;
      // Post publicly and its siblings (services/bot_outward.py), kept on the bot's own record as the server does.
      if ((m = route.match(/^\/api\/agents\/([^/]+)\/outward-switches$/)) && method === 'PUT' && state.hostOn('bot_outward_switches')) {
        (root().outward ||= []).push([m[1], body]);
        if (root().failNext) { root().failNext = false; return refuse(500, 'disk full'); }
        const bot = state.botsCore.agents.find(a => a.id === m[1]);
        bot.outward_switches = { ...bot.outward_switches, ...body };
        return outward(bot);
      }
      const log = (root().log ||= []);
      if ((m = route.match(/^\/api\/bots\/([^/]+)\/models$/)) && method === 'POST') {
        log.push([m[1], body]);
        if (root().failNext) { root().failNext = false; return refuse(500, 'disk full'); }
        const bot = root().bots[m[1]], at = bot.models.findIndex(x => x.key === body.key);
        if (body.op === 'on' || body.op === 'off') bot.on = body.op === 'on';
        else if (body.op === 'add') {
          const found = all().find(x => x.endpoint_id === body.endpoint_id && (x.model || null) === (body.model || null));
          if (!found) return refuse(404, 'That model is not connected.');
          bot.models.splice(body.at ?? bot.models.length, 0, { ...found, good_for: body.good_for || found.good_for || 'everyday' });
        } else if (at < 0) return refuse(404, 'That model is not on the list.');
        else if (body.op === 'remove') { if (at === 0) return refuse(409, 'Make another model the default first.'); bot.models.splice(at, 1); }
        else if (body.op === 'good_for') bot.models[at].good_for = body.good_for;
        else if (body.op === 'default') bot.models.unshift(...bot.models.splice(at, 1));
        return view(m[1]);
      }
      if ((m = route.match(/^\/api\/bot-model-holds\/([^/]+)\/(retry|use|cancel)$/)) && method === 'POST') {
        const hold = root().holds?.[m[1]];
        log.push([m[2], m[1], body]);
        if (!hold) return refuse(404, 'That job is not waiting.');
        const settle = next => { for (const chat of Object.values(root().chats || {})) if (chat.model_hold?.id === m[1]) chat.model_hold = next; };
        if (m[2] === 'cancel') { delete root().holds[m[1]]; settle(null); return { cancelled: true }; }
        const model = m[2] === 'use' ? all().find(x => x.endpoint_id === body.endpoint_id) : { name: 'Sonnet 5.6', account: 'Claude · Work' };
        if (m[2] === 'retry' && root().signsIn === false) {
          const failed = { ...hold, state: 'failed', title: 'Still not connected', body: 'Claude · Work did not answer. Nothing was run.' };
          root().holds[m[1]] = failed; settle(failed);
          return { hold: failed };
        }
        delete root().holds[m[1]]; settle(null);
        return { hold: { ...hold, state: 'going', title: `Starting with ${model.name}`, body: `${model.account} is connected${m[2] === 'use' ? '' : ' again'}.` } };
      }
      if (/^\/api\/model-sign-ins\/[^/]+\/[^/]+\/sign-in$/.test(route) && root().signIns) { log.push(['sign-in', route]); return { ok: true }; }
      if (/^\/api\/cookbook\/engine\/start\//.test(route)) { log.push(['start', route]); for (const bot of Object.values(root().bots)) for (const x of bot.models) if (x.kind === 'local') Object.assign(x, { ok: true, why: null }); return { running: true }; }
      return undefined;
    },
  };
};
