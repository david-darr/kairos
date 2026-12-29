// One-tap calls (2026-11-10, David: "users just want to click call and immediately be put into a call with their agent").
// What a call starts with when nobody opens Call settings. Pure functions, no DOM and no imports, so
// scripts/test_call_defaults.cjs checks every rule in plain node.

const CLI = new Set(['claude_cli', 'codex_cli', 'antigravity_cli']);
// When Kairos has measured nothing, the order it tries kinds in: Claude Code (on Haiku its first sentence came in about
// 0.6 s, see core/cli_dialogue.py), then a local model (fast once loaded, slow to load the first time).
const KIND_ORDER = { claude_cli: 1, local: 2, codex_cli: 3, antigravity_cli: 4 };

// A model version the call can send for this connection. A sign-in may send none: Claude Code then talks on Haiku,
// Codex and Antigravity on their own default. An API or local connection needs one.
function usableModel(choice, wanted) {
  if (!choice) return null;
  const model = (wanted ?? '').trim();
  if (choice.kind === 'claude_cli') return model;
  if (CLI.has(choice.kind)) return model || (choice.model || '').trim();
  return model || (choice.model || '').trim() || null;
}

// Conversation model: what this bot's calls last used if it still exists, else the bot's own connection, else the
// quickest sign-in or local model Kairos knows about (measured time to first output, then KIND_ORDER). One marked slower is
// skipped while another can be used. An API key costs money each time, so nobody gets one unasked while anything else can
// talk (core/default_model.py); alone it is used, with the source 'key', and named as one. Returns { endpoint, model, source }
// or null when there is no connection.
export function pickConversation(choices, saved = {}, agent = {}) {
  const list = Array.isArray(choices) ? choices : [];
  if (list.some(choice => choice.listed)) {   // a bot with its own list of models: the person's choice on it, else none is named and the bot picks
    const kept = list.find(choice => choice.id === saved?.endpoint);
    const model = usableModel(kept, saved?.model);
    return model !== null && kept.models?.includes(model) ? { endpoint: kept.id, model, source: 'last' } : { endpoint: '', model: '', source: 'list' };
  }
  const byId = id => list.find(choice => choice.id === id);
  const usable = list.filter(choice => usableModel(choice, '') !== null), free = usable.filter(choice => choice.kind !== 'api');
  const fast = free.filter(choice => !choice.slower);
  const last = byId(saved?.endpoint);
  if (last && usableModel(last, saved.model) !== null) return { endpoint: last.id, model: usableModel(last, saved.model), source: 'last' };
  const own = byId(agent?.endpoint_id);
  if (own && (!own.slower || !fast.length)) {
    const model = usableModel(own, own.kind === 'claude_cli' ? '' : agent.model_override || '');
    if (model !== null) return { endpoint: own.id, model, source: 'bot' };
  }
  const pool = [fast, free, usable].find(some => some.length) || [];
  if (!pool.length) return null;
  const measured = choice => Number.isFinite(choice.first_output_s) ? choice.first_output_s : Infinity;
  const best = pool.map((choice, at) => ({ choice, at })).sort((a, b) => measured(a.choice) - measured(b.choice)
    || (KIND_ORDER[a.choice.kind] ?? 9) - (KIND_ORDER[b.choice.kind] ?? 9) || a.at - b.at)[0].choice;
  return { endpoint: best.id, model: usableModel(best, ''), source: free.length ? 'fastest' : 'key' };
}

// The label a connection gets in Call settings. `picked`: what pickConversation answered.
export function conversationLabel(choice, picked = null) {
  if (picked?.source === 'key' && picked.endpoint === choice.id) return `${choice.name} (API key: costs money each time)`;
  return choice.slower ? `${choice.name} (slower)` : choice.name;
}

export const isCliKind = kind => CLI.has(kind);

// Speech recognition: an already downloaded model (the one the person chose, then the server's choice for this computer,
// core/speech.py call_model, then Base, then any), else the server's choice to download once. Returns { name, download } or null when recognition is not in this build.
export function pickSpeechModel(speech, savedModel = '') {
  if (!speech?.engine_available) return null;
  const models = Array.isArray(speech.models) ? speech.models : [];
  const ready = models.filter(item => item.downloaded);
  const preferred = speech.call_model || 'small.en';
  const found = ready.find(item => item.name === savedModel) || ready.find(item => item.name === preferred) || ready.find(item => item.name === 'base.en') || ready[0];
  if (found) return { name: found.name, download: false };
  const fallback = models.find(item => item.name === preferred) || models[0];
  return fallback ? { name: fallback.name, download: true } : null;
}

// Call mode. A bot's own Local or Realtime (its panel) wins. A bot left on "Same as Settings" ("turns", the default)
// follows the account's Voice (Settings > Models and voice > Speech and voice, GET /api/voice-engines): GPT-Live there means a GPT-Live call, anything
// else a local call. "live" is the older GPT-Live mode, now a realtime choice. Realtime with no realtime connection, or
// in a group call, falls back to Local and says so. Returns { mode, fellBack, source: 'bot' | 'voice', endpoint }; endpoint
// is the GPT-Live choice's id when GPT-Live was asked for and is there, else null (the bot's own realtime choice applies).
export function pickCallMode(agent = {}, realtimeChoices = [], room = false, voice = '') {
  const list = Array.isArray(realtimeChoices) ? realtimeChoices : [];
  const own = agent.call_mode;
  const follows = !['realtime', 'live', 'local'].includes(own);
  const source = follows ? 'voice' : 'bot';
  const wanted = own === 'realtime' || own === 'live' || (follows && voice === 'gpt_live') ? 'realtime' : 'local';
  if (wanted === 'local') return { mode: 'local', fellBack: false, source, endpoint: null };
  const live = list.find(choice => choice?.provider === 'openai_live');
  if (room || !list.length || (follows && !live)) return { mode: 'local', fellBack: true, source, endpoint: null };
  return { mode: 'realtime', fellBack: false, source, endpoint: follows || own === 'live' ? live?.id || null : null };
}

// The voice: the bot's saved voice (its panel's voice, then the call screen's last choice), else the account's Voice
// engine when it is ready (`catalog` is GET /api/agent-calls/voices, which always describes that engine: Kokoro for
// Kairos Voice, ElevenLabs, Voicebox), else the device voice. Returns { provider, model, voice }.
export function pickVoice(agent = {}, saved = {}, catalog = null) {
  const voices = Array.isArray(catalog?.voices) ? catalog.voices : [];
  const models = Array.isArray(catalog?.models) ? catalog.models : [];
  const ready = !catalog?.error && voices.length > 0 && models.length > 0;
  const has = id => voices.some(voice => voice.id === id);
  if (ready && agent.voice_id && has(agent.voice_id)) return { provider: 'neural', model: models.includes(saved?.model) ? saved.model : models[0], voice: agent.voice_id };
  if (saved?.provider === 'device') return { provider: 'device', model: '', voice: '' };
  if (saved?.provider === 'neural' && ready && models.includes(saved.model) && has(saved.voice)) return { provider: 'neural', model: saved.model, voice: saved.voice };
  if (ready) return { provider: 'neural', model: models[0], voice: (voices.find(voice => voice.id === 'default') || voices[0]).id };
  return { provider: 'device', model: '', voice: '' };
}

// The call setup card's "The voice is not connected" (2.4.0): the voice the person chose does not answer. Chosen means
// their own saved engine voice on this device, or a voice server someone connected (anything but the built-in Kokoro);
// someone who never chose one, or chose the device voice, gets the built-in voice with no card. Returns null, or the
// inset line: a server's address and "no answer", or the engine by name.
export function voiceLost(saved = {}, catalog = null) {
  const ready = !catalog?.error && Array.isArray(catalog?.voices) && catalog.voices.length > 0 && Array.isArray(catalog?.models) && catalog.models.length > 0;
  if (ready || saved?.provider === 'device') return null;
  const protocol = catalog?.protocol || 'kokoro';
  if (saved?.provider !== 'neural' && (protocol === 'kokoro' || protocol === 'pocket')) return null;
  if (protocol === 'kokoro') return { where: 'Kokoro', what: 'not downloaded' };
  if (protocol === 'pocket') return { where: 'Kairos Voice', what: 'no answer' };
  if (protocol === 'elevenlabs') return { where: 'ElevenLabs', what: 'no answer' };
  return { where: String(catalog?.url || 'The voice server'), what: 'no answer' };
}

// The Kairos voices are not on this computer: offered once, before a call, to a person who may download them. `seen`: they
// were asked before (either answer counts). Only where a built-in or device voice speaks; an engine someone chose stays.
export function voiceOffer(catalog, seen) {
  const offer = catalog?.offer;
  return offer?.name && !seen ? { name: String(offer.name), sizeMb: Number(offer.size_mb) || 0 } : null;
}

// Paid realtime voice is agreed once per bot and connection, then remembered on this device.
export const consentKey = (agentId, endpointId) => `kairos:call-consent:${agentId}:${endpointId}`;
