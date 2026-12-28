// A bot that answers in an ordinary chat: the words and the rules, no page (chatBot.js draws them; checked in
// scripts/test_chat_bot_words.cjs). `state` is what GET /api/chat-bot/chats/{id} answers (services/chat_bot_service.py).

/** Pick rows from this many bots up get a Find box. */
export const FIND_FROM = 8;

export const lineText = line => line?.bot ? `${line.bot.name} answers from here` : 'Kairos answers from here';
/** Undo stays on the newest line while it can be taken back, and only where someone was replaced. */
export const lineUndo = (line, newest) => !!(newest && line?.undo && (line.before || !line.bot));

export const promptText = (state, usual) => !state?.bot ? usual : `Message ${state.bot.name}`;

/** Bots to show for what is typed in Find: by name or job. */
export function findBots(bots, query) {
  const q = String(query || '').trim().toLowerCase();
  return q ? bots.filter(b => `${b.name} ${b.job}`.toLowerCase().includes(q)) : bots;
}

/** The two lists of the card: [heading, rows of [icon, name, value]]. */
export function accessRows(name, access) {
  const { brings, gives } = access;
  return [[`${name} brings`, [['shield', 'Approvals', brings.approvals], ['plug', 'Connections', brings.connections.length ? brings.connections.join(', ') : 'None'],
    ['book', 'Memory', brings.memory]]],
  ['This chat gives', [['folder', 'Project', gives.project ? `${gives.project.name}, files and instructions` : 'None'],
    ...(gives.folder ? [['code', 'Folder', `${gives.folder}, read and change`]] : []), ['chat', 'Messages', gives.messages]]]];
}
export const notShared = access => access.not_shared?.length ? `Not shared: ${access.not_shared.join(', ')}, connected for Kairos only.` : '';
export const jobAndModel = (bot, model) => [bot.job, model?.name].filter(Boolean).join(' · ');

/** The model button's list for a bot that picks its model for each message: its own list, and the way back to its pick. A local
 * connection has one model and takes no version (services/chat_controls.py), so none is sent for it. */
export function choiceGroups(choice) {
  if (!choice?.on) return null;
  return Object.assign([{ label: 'It picks', items: [{ key: 'auto', auto: true, name: 'A model for each job', current: !choice.pinned }] },
    { label: 'Always this one', items: (choice.models || []).map(m => ({ key: m.key, endpointId: m.endpoint_id, model: m.kind === 'local' ? undefined : m.model ?? undefined, name: m.name, mark: m.mark, current: m.key === choice.pinned })) }], { only: true });
}
/** The mark beside "Pia 4 models": none while it picks among several, the first one's when none is connected. */
export function whoMark(state, connection) {
  const choice = state?.model_choice;
  if (!choice?.on) return state?.model ? connection : '';
  if (choice.pinned) return choice.models.find(m => m.key === choice.pinned)?.mark || connection;
  return choice.usable && choice.count > 1 ? '' : choice.models?.[0]?.mark || '';
}

/** The one bar over the prompt, or null. `block`: the prompt takes no message for the bot until something is chosen.
 * acts: [name, words, primary]. `failed`: {name} of a bot that could not be added (this window's own). */
export function answerBar(state, { failed = null, forKairos = false } = {}) {
  const kairos = ['kairos', 'Ask Kairos'], own = !!state?.can_change;
  if (failed) return { key: 'failed', text: failed.text || `Could not add ${failed.name}. ${state?.bot ? state.bot.name : 'Kairos'} still answers.`, tone: 'failed', acts: [['retry', 'Try again', 'link']] };
  if (!state) return null;
  if (state.pending) return { key: 'later', text: `${state.pending.bot?.name || 'Kairos'} answers after this reply.`, acts: own ? [['undo-later', 'Undo', 'link']] : [] };
  const name = state.bot?.name;
  if (state.waiting && state.bot) {
    const n = state.waiting.busy;
    return { key: 'busy', text: `${name} is busy${n ? ` in ${n} other ${n === 1 ? 'chat' : 'chats'}` : ''}. Your message is next.`, block: true, acts: own ? [kairos] : [] };
  }
  if (state.model_hold && state.bot) return null;   // its card says it, over the prompt (chatBot.js; botsModelChoice.js mountHold)
  if (forKairos && state.bot) return { key: 'once', text: 'Kairos answers your next message.', acts: [['bot', 'Undo', 'link']] };
  const cannot = { off: [`${name} is off.`, ['on', 'Turn on', 'primary']], archived: [`${name} is archived.`, ['restore', `Restore ${name}`, 'primary']],
    no_model: [`None of ${name}’s models is connected.`, ['fix', 'Fix', 'primary']] }[state.status];
  if (state.bot && cannot) return { key: state.status, text: cannot[0], block: true, acts: own ? [kairos, cannot[1]] : [kairos] };
  if (state.deleted) return { key: 'deleted', text: `${state.deleted.name} was deleted. Kairos answers now.`, acts: own ? [['pick', 'Choose a bot']] : [] };
  if (state.moved && state.bot) {
    const { to, from } = state.moved;
    return { key: 'moved', text: to ? `Now in ${to.name}. ${name} can use its files${from ? `, not ${from.name}’s` : ''}.` : `Out of ${from?.name || 'its project'}. ${name} cannot use its files now.`,
      acts: own ? [['unmove', 'Undo', 'link']] : [] };
  }
  return null;
}
