// One-tap calls (static/js/callDefaults.js): what a call starts with when nobody opens Call settings. Plain node.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const load = file => import('data:text/javascript;base64,' + Buffer.from(fs.readFileSync(file, 'utf8')).toString('base64'));

(async () => {
  const d = await load('static/js/callDefaults.js');

  // ---- a bot with its own list of models (F136): it picks, unless the person chose one that is still on the list ----
  const listed = [{ id: 'claude', name: 'Claude', kind: 'claude_cli', model: 'sonnet', listed: true, models: ['sonnet', 'opus'] },
    { id: 'home', name: 'Home', kind: 'local', model: 'qwen3', listed: true, models: ['qwen3'] }];
  assert.deepEqual(d.pickConversation(listed, {}, { endpoint_id: 'claude', model_override: 'opus' }), { endpoint: '', model: '', source: 'list' });
  assert.deepEqual(d.pickConversation(listed, { endpoint: 'claude', model: 'opus' }, {}), { endpoint: 'claude', model: 'opus', source: 'last' });
  for (const saved of [{ endpoint: 'claude', model: '' }, { endpoint: 'claude', model: 'haiku' }, { endpoint: 'api', model: 'gpt-mini' }])
    assert.equal(d.pickConversation(listed, saved, {}).source, 'list', 'a choice from before the list is not named');

  // ---- the model a call talks on, in the chat's words (AR26) ----
  const { callModelText, callDetailsNode } = await load('static/js/callSummaryDetails.js');
  assert.equal(callModelText({ name: 'Opus 5.6', reason: 'Claude is at its limit' }), 'Opus 5.6 · Claude is at its limit');
  assert.equal(callModelText({ name: 'Opus 5.6', reason: '' }), 'Opus 5.6');
  assert.equal(callModelText(null), '', 'an older call says nothing');
  const doc = { createElement: tag => ({ tag, textContent: '', kids: [], append(...kids) { this.kids.push(...kids); } }) };
  const fold = callDetailsNode({ seconds: 65, model: { name: '<b>x</b>', reason: 'default' } }, () => {}, doc);
  assert.deepEqual(fold.kids.map(k => k.textContent), ['Details', 'Length: 1 min 5 s.', 'Model: <b>x</b> · default'], 'as text');

  // ---- what the call screen asks for (agentCall.js loadChoices): the bot's or the room's list, and why there is none (F138) ----
  const screen = fs.readFileSync('static/js/agentCall.js', 'utf8');
  const source = screen.slice(screen.indexOf("let modelRefusal = '';"), screen.indexOf('async function loadSetup()'));
  const asks = async (controller, agent, room, answer) => {
    const urls = [];
    const run = new Function('controller', 'agent', 'room', 'api', `${source}\nreturn { loadChoices, why: () => modelRefusal };`)(controller, agent, room, async url => { urls.push(url); return answer(); });
    return { rows: await run.loadChoices(), url: urls[0], why: run.why() };
  };
  const plain = '/api/agent-calls/choices', rows = () => listed;
  assert.equal((await asks({}, { id: '' }, null, rows)).url, plain, 'a call with Kairos, as before');
  assert.equal((await asks({}, { id: 'b1' }, null, rows)).url, plain);
  assert.equal((await asks({}, { id: 'b1', model_choice: 'on' }, null, rows)).url, `${plain}?agent_id=b1`);
  assert.equal((await asks({ picksModel: () => false }, { id: 'b1', model_choice: 'on' }, null, rows)).url, plain, 'turned off since');
  const group = { picksModel: () => true, roomId: () => 'r1' };
  assert.equal((await asks(group, { id: 'room-r1' }, group, rows)).url, `${plain}?room_id=r1`);
  const apart = await asks(group, { id: 'room-r1' }, group, () => { throw new Error('409: Ada and Bo have no model in common.'); });
  assert.deepEqual([apart.rows, apart.why], [[], 'Ada and Bo have no model in common.']);
  await assert.rejects(asks(group, { id: 'room-r1' }, group, () => { throw new Error('500: no'); }), /500/);

  // ---- conversation model -----------------------------------------------------------------------------------------
  const api = { id: 'api', name: 'OpenAI', kind: 'api', model: 'gpt-mini' };
  const local = { id: 'local', name: 'Ollama', kind: 'local', model: 'llama3.2' };
  const claude = { id: 'claude', name: 'Claude', kind: 'claude_cli', model: 'opus' };
  const codex = { id: 'codex', name: 'Codex', kind: 'codex_cli', model: '', slower: true };
  const all = [local, codex, claude, api];
  assert.deepEqual(d.pickConversation(all, { endpoint: 'local', model: 'qwen3' }, { endpoint_id: 'api' }), { endpoint: 'local', model: 'qwen3', source: 'last' }, 'what this bot last used wins');
  assert.equal(d.pickConversation(all, { endpoint: 'gone', model: 'x' }, { endpoint_id: 'api' }).endpoint, 'api', 'a vanished last choice falls through to the bot');
  assert.deepEqual(d.pickConversation(all, {}, { endpoint_id: 'local', model_override: 'phi3' }), { endpoint: 'local', model: 'phi3', source: 'bot' }, "the bot's own connection, with its version");
  assert.deepEqual(d.pickConversation(all, {}, { endpoint_id: 'claude', model_override: 'opus' }), { endpoint: 'claude', model: '', source: 'bot' }, 'Claude Code talks on its fast default, not the work model');
  assert.equal(d.pickConversation(all, {}, { endpoint_id: 'codex' }).source, 'fastest', 'a slower bot connection gives way while a quicker one exists');
  assert.deepEqual(d.pickConversation([codex, api], {}, { endpoint_id: 'codex' }), { endpoint: 'codex', model: '', source: 'bot' }, 'but not to a key');
  assert.deepEqual(d.pickConversation([codex], {}, { endpoint_id: 'codex' }), { endpoint: 'codex', model: '', source: 'bot' }, 'but is used when it is all there is');
  assert.deepEqual(d.pickConversation(all, {}, {}), { endpoint: 'claude', model: '', source: 'fastest' }, 'nothing measured: Claude Code first, never the key');
  assert.equal(d.pickConversation([codex, local, api], {}, {}).endpoint, 'local', 'then local');
  assert.equal(d.pickConversation([{ ...claude, first_output_s: 1.9 }, { ...local, first_output_s: 0.3 }], {}, {}).endpoint, 'local', 'the measured quickest wins');
  assert.equal(d.pickConversation([{ ...claude, first_output_s: 0.4 }, { ...local, first_output_s: 0.9 }], {}, {}).endpoint, 'claude', 'whichever it is');
  assert.equal(d.pickConversation([{ ...api, first_output_s: 0.1 }, { ...local, first_output_s: 3 }], {}, {}).endpoint, 'local', 'a key costs money each time: not taken for being quicker');
  assert.equal(d.pickConversation([api, codex], {}, {}).endpoint, 'codex', 'nor for the other being a slower sign-in');
  // A key only when nothing else can talk, and then it is named as one.
  const key = d.pickConversation([api, { ...local, model: '' }], {}, {});
  assert.deepEqual(key, { endpoint: 'api', model: 'gpt-mini', source: 'key' });
  assert.equal(d.pickConversation([{ ...api, first_output_s: 1.9 }, { ...api, id: 'api2', first_output_s: 0.3 }], {}, {}).endpoint, 'api2', 'the quickest of the keys');
  assert.equal(d.conversationLabel(api, key), 'OpenAI (API key: costs money each time)');
  assert.equal(d.conversationLabel(api, d.pickConversation(all, { endpoint: 'api', model: 'gpt-mini' }, {})), 'OpenAI', 'one the person chose is not explained');
  assert.equal(d.pickConversation([{ ...api, model: '' }, local], {}, {}).endpoint, 'local', 'an API connection with no version cannot be sent');
  assert.equal(d.pickConversation([codex, { ...codex, id: 'agy', kind: 'antigravity_cli' }], {}, {}).endpoint, 'codex', 'only slower ones: still a call');
  assert.equal(d.pickConversation([], {}, {}), null, 'no connection at all: nothing to call with');
  assert.equal(d.conversationLabel(codex), 'Codex (slower)'); assert.equal(d.conversationLabel(api), 'OpenAI');

  // ---- speech recognition ------------------------------------------------------------------------------------------
  const speech = (models, extra = {}) => ({ engine_available: true, call_model: 'small.en', models, ...extra });
  assert.deepEqual(d.pickSpeechModel(speech([{ name: 'base.en', downloaded: true }, { name: 'small.en', downloaded: true }]), 'base.en'), { name: 'base.en', download: false }, 'the saved model when it is here');
  assert.deepEqual(d.pickSpeechModel(speech([{ name: 'base.en', downloaded: true }, { name: 'small.en', downloaded: false }]), 'small.en'), { name: 'base.en', download: false }, 'any downloaded model beats a download');
  assert.deepEqual(d.pickSpeechModel(speech([{ name: 'base.en', downloaded: false }, { name: 'small.en', downloaded: false }])), { name: 'small.en', download: true }, 'none here: download the call default once');
  assert.deepEqual(d.pickSpeechModel({ ...speech([{ name: 'tiny.en', downloaded: true }, { name: 'base.en', downloaded: true }, { name: 'small.en', downloaded: true }]), call_model: 'base.en' }), { name: 'base.en', download: false }, 'the server knows what keeps up here');
  assert.deepEqual(d.pickSpeechModel(speech([{ name: 'tiny.en', downloaded: true }, { name: 'base.en', downloaded: true }])), { name: 'base.en', download: false }, 'Base before Tiny, whatever stands first in the list');
  assert.equal(d.pickSpeechModel({ engine_available: false, models: [] }), null);

  // ---- call mode ---------------------------------------------------------------------------------------------------
  const L = (extra = {}) => ({ mode: 'local', fellBack: false, source: 'voice', endpoint: null, ...extra });
  const liveChoice = { id: 'live:k', provider: 'openai_live' };
  assert.deepEqual(d.pickCallMode({}), L(), 'Local when unset and the Voice is Kairos Voice');
  assert.deepEqual(d.pickCallMode({ call_mode: 'turns' }, [{}], false, 'kairos'), L());
  assert.deepEqual(d.pickCallMode({ call_mode: 'turns' }, [liveChoice], false, 'elevenlabs'), L(), 'ElevenLabs is a local call with that voice');
  assert.deepEqual(d.pickCallMode({ call_mode: 'turns' }, [{ id: 'k' }, liveChoice], false, 'gpt_live'), { mode: 'realtime', fellBack: false, source: 'voice', endpoint: 'live:k' }, 'the Voice comes before Local if unset: GPT-Live');
  assert.deepEqual(d.pickCallMode({}, [{ id: 'k', provider: 'openai' }], false, 'gpt_live'), L({ fellBack: true }), 'GPT-Live with no OpenAI key: Local, and the call says so');
  assert.deepEqual(d.pickCallMode({ call_mode: 'local' }, [liveChoice], false, 'gpt_live'), { mode: 'local', fellBack: false, source: 'bot', endpoint: null }, "a bot set to Local overrides the Voice");
  assert.deepEqual(d.pickCallMode({ call_mode: 'realtime' }, [{ id: 'k' }]), { mode: 'realtime', fellBack: false, source: 'bot', endpoint: null }, "a bot set to Realtime uses its own realtime choice");
  assert.deepEqual(d.pickCallMode({ call_mode: 'live' }, [{ id: 'k' }]), { mode: 'realtime', fellBack: false, source: 'bot', endpoint: null }, 'the older GPT-Live mode is realtime');
  assert.equal(d.pickCallMode({ call_mode: 'live' }, [{ id: 'k' }, liveChoice]).endpoint, 'live:k', 'and picks GPT-Live when it is offered');
  assert.deepEqual(d.pickCallMode({ call_mode: 'realtime' }, []), { mode: 'local', fellBack: true, source: 'bot', endpoint: null }, 'no key: Local, and the call says so');
  assert.deepEqual(d.pickCallMode({ call_mode: 'realtime' }, [{ id: 'k' }], true), { mode: 'local', fellBack: true, source: 'bot', endpoint: null }, 'group calls are local');
  assert.equal(d.pickCallMode({}, [liveChoice], true, 'gpt_live').mode, 'local', 'group calls are local even on GPT-Live');

  // ---- voice -------------------------------------------------------------------------------------------------------
  const kokoro = { protocol: 'kokoro', models: ['kokoro'], voices: [{ id: 'af', name: 'A' }, { id: 'default', name: 'Default' }] };
  assert.deepEqual(d.pickVoice({ voice_id: 'af' }, {}, kokoro), { provider: 'neural', model: 'kokoro', voice: 'af' }, "the bot's saved voice");
  assert.deepEqual(d.pickVoice({}, {}, kokoro), { provider: 'neural', model: 'kokoro', voice: 'default' }, 'else Kairos Voice speaks with Kokoro when it is ready');
  assert.deepEqual(d.pickVoice({}, {}, { ...kokoro, error: 'Kokoro is not installed', models: [], voices: [] }), { provider: 'device', model: '', voice: '' }, 'else the device voice');
  const missing = { ...kokoro, offer: { name: 'pocket', size_mb: 147 } };
  assert.deepEqual(d.voiceOffer(missing, false), { name: 'pocket', sizeMb: 147 }, 'the Kairos voices are offered while they are missing');
  assert.equal(d.voiceOffer(missing, true), null, 'once only');
  assert.equal(d.voiceOffer(kokoro, false), null, 'and never when the server offers none');
  assert.equal(d.voiceOffer(null, false), null);
  assert.deepEqual(d.pickVoice({}, { provider: 'device' }, kokoro).provider, 'device', 'a device voice chosen in Call settings stays');
  const box = { protocol: 'voicebox', models: ['profile'], voices: [{ id: 'p1' }, { id: 'p2' }] };
  assert.deepEqual(d.pickVoice({}, { provider: 'neural', model: 'profile', voice: 'p2' }, box), { provider: 'neural', model: 'profile', voice: 'p2' }, 'a saved engine voice stays while it is offered');
  assert.deepEqual(d.pickVoice({}, {}, box), { provider: 'neural', model: 'profile', voice: 'p1' }, 'the Voice chosen in Settings (Voicebox here) is used with its first voice');
  assert.deepEqual(d.pickVoice({}, {}, { protocol: 'elevenlabs', models: ['eleven_flash_v2_5'], voices: [{ id: 'r' }] }).provider, 'neural', 'ElevenLabs as the Voice speaks in calls');

  assert.equal(d.consentKey('bot', 'k'), 'kairos:call-consent:bot:k');
  console.log('PASS call defaults: conversation, speech model, call mode, voice and consent key');
})().catch(error => { console.error(error); process.exit(1); });
