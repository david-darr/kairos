// The row under a bot conversation's prompt bar (2.4.0 step A; Bots spec: "Under it on the right: the usage ring and the
// model button. Nothing on the left."). The same two pieces Chats draws (chatUsageRing.js, modelEffortPopup.js), fed
// from the conversation's state (/api/bot-chat/<id>/state, model: {endpoint_id, model, override, effort}). A pick changes
// this conversation's model through the route Chats and the bot panel use (POST /api/sessions/<id>/model); the bot's own
// default stays in its settings. A phone keeps the header's model (CSS hides this row under 769 px, as in Chats).
import { api, el } from './api.js';
import { choiceGroups } from './chatBotModel.js';
import { createModelButton } from './modelEffortPopup.js';
import { newestPerFamily } from './modelEffortModel.js';
import { mountUsageRing } from './chatUsageRing.js';

const PICKABLE = ['claude_cli', 'codex_cli', 'antigravity_cli', 'api'];
const catalogs = new Map();  // endpoint id -> { at, value }: read again after 30 s, as in Chats
async function catalogOf(endpoint) {
  if (!PICKABLE.includes(endpoint.kind)) return [];
  const hit = catalogs.get(endpoint.id);
  if (hit && Date.now() - hit.at < 30000) return hit.value;
  const value = await api(`/api/models/${encodeURIComponent(endpoint.id)}/catalog`).catch(() => null);
  if (value) catalogs.set(endpoint.id, { at: Date.now(), value });
  return value || [];
}

// options: sessionId() -> this conversation; busy() -> a reply is running; clear() -> the bar the card must not cover;
//   onChanged() -> read the conversation's state again; onSetup() -> no model connection yet
export function botContextReading(percent) {
  if (!Number.isFinite(percent)) return null;
  const full = Math.round(percent);
  return { value: `${full}%`, detail: 'full', percent: Math.min(full, 100), level: full >= 90 ? 'high' : full >= 70 ? 'warn' : 'ok', title: `Context ${full}% full` };
}
export function mountBotsModelRow({ sessionId, busy = () => false, clear = () => null, onChanged = () => {}, onSetup = () => {}, onContext } = {}) {
  let model = null, choice = null, endpoints = null, unread = false, shown = [], disposed = false, generation = 0;
  const ring = mountUsageRing({ placement: 'foot', ownContext: true, onContext });
  // A read that failed is asked again next time, and never counts as no model connected.
  const loadEndpoints = async () => {
    endpoints ||= await api('/api/models/choices').then(list => (Array.isArray(list) ? list : null), () => null);
    unread = !endpoints;
    return endpoints || [];
  };
  const save = async body => {
    const sid = sessionId();
    if (!sid || busy()) return;
    try {
      await api(`/api/sessions/${encodeURIComponent(sid)}/model`, { method: 'POST', body: JSON.stringify(body) });
      await onChanged();
    } catch (_) { /* api() shows the reason */ }
  };
  const button = createModelButton({ id: 'bots-model-btn', label: 'Model for this conversation', placement: 'up', clear,
    // The effort is per model: a new effort keeps this conversation's model as it is.
    onEffort: effort => model && save({ model_endpoint_id: model.endpoint_id, model_override: model.override ?? null, effort }),
    loadModels: async () => {
      // A bot that picks its model for each job: only its own list, and the way back to its own pick.
      if (choice?.on) return choiceGroups({ ...choice, pinned: choice.pinned_key });
      const list = await loadEndpoints();
      if (unread) return [{ label: 'Models', note: 'The models could not be read.' }, { action: true, label: 'Try again', onClick: () => update(...shown) }];
      const lists = await Promise.all(list.map(catalogOf));
      return list.map((other, at) => {
        const here = other.id === model?.endpoint_id, current = here ? (model?.model || '') : '';
        const catalog = lists[at] || [];
        const items = catalog.length
          ? newestPerFamily(catalog, current).map(m => ({ key: `${other.id}:${m.id}`, endpointId: other.id, model: m.id, name: m.display_name || m.id,
            mark: other.mark, current: here && !!current && (m.id === current || m.alias === current) }))
          : [{ key: other.id, endpointId: other.id, name: other.model || other.name, mark: other.mark, current: here }];
        // A model in use that the list does not carry (a custom ID) still shows, checked, at the top of its connection.
        if (here && catalog.length && !items.some(item => item.current)) items.unshift({ key: `${other.id}:${current || 'default'}`, endpointId: other.id,
          model: current || undefined, name: current || other.model || other.name, mark: other.mark, current: true });
        return { label: other.name, items };
      });
    },
    // A pick starts the new model at its own default effort.
    onPick: item => save(item.auto ? { model_endpoint_id: null } : { model_endpoint_id: item.endpointId, ...(item.model !== undefined ? { model_override: item.model } : {}), effort: null }),
    onSetup });
  button.wrap.classList.add('bots-model-mep');
  const root = el('div', { class: 'chat-under bots-chat-under', role: 'group', 'aria-label': "This conversation's usage and model" }, [
    el('div', { class: 'chat-under-start' }), el('div', { class: 'chat-under-end' }, [ring.button, button.wrap])]);

  // choice: { on, count, usable, models, pinned } for a bot that picks its model for each job (botsModelChoice.js), else null.
  async function update(next, picks = null) {
    shown = [next, picks];
    choice = picks;
    model = next && next.endpoint_id ? next : null;
    const mine = ++generation;
    ring.setEndpoint(model?.endpoint_id || null);
    const list = await loadEndpoints();
    if (disposed || mine !== generation) return;
    const ep = model ? list.find(item => item.id === model.endpoint_id) : null;
    const catalog = ep ? await catalogOf(ep) : [];
    if (disposed || mine !== generation) return;
    const known = model?.model ? catalog.find(m => m.id === model.model || m.alias === model.model) || null : null;
    if (choice?.on && !choice.pinned_key) {
      const none = !choice.usable;
      button.update({ mark: none ? choice.models?.[0]?.mark || '' : '', name: none ? 'Not connected' : `${choice.count} ${choice.count === 1 ? 'model' : 'models'}`, levels: [], current: null, defaultEffort: '', setup: false, choose: true, disabled: busy() });
      button.refreshModels();
      return;
    }
    button.update({ mark: ep?.mark || '', name: known ? known.display_name : (model?.model || ep?.name || (unread ? 'Models could not be read' : list.length ? 'Choose model' : 'Set up a model')),
      levels: known?.supported_efforts || [], current: model?.effort ?? null, defaultEffort: known?.default_effort || '',
      setup: !unread && !list.length, choose: unread || (!ep && !model?.model && !!list.length), disabled: busy() });
    button.refreshModels();
  }
  return {
    root,
    update,
    // A reply ended: the plan's usage moved.
    replied: () => ring.refresh(),
    // How full this conversation is, as the chip Chats shows beside the ring: from 70% (amber) and 90% (red); null shows none.
    setContext: percent => ring.setContext(botContextReading(percent)),
    setBusy: on => button.update({ disabled: !!on }),
    dispose() { disposed = true; button.close?.(); ring.dispose(); },
  };
}
