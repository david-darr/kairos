// The model button of Studio's prompt bars (Create and the video editor): Home's (modelEffortPopup.js, 2.4.0 prompt bar).
// Its card lists each connection with the newest model of each family, the one in use checked, and ends with All models,
// which turns the same card into every model. A pick is a binding: { endpoint_id, model?, effort? }, where `model` is a
// model within the connection (absent: the connection's own) and `effort` a thinking level that model publishes.
import { api } from './api.js';
import { createModelButton } from './modelEffortPopup.js';
import { newestPerFamily } from './modelEffortModel.js';

/**
 * connections(): [{ id, name, model, mark }], the ones this prompt bar may use. get(): the binding or null.
 * unavailable(): connections that cannot do this work ({ name, tasks.plan_and_edit.why }), listed with the reason.
 * unread(): the connections could not be read, which is not "none connected": the button says so and its card offers Try again (onRetry).
 * set(binding): store it (the caller saves and repaints). Returns { wrap, button, paint(options), load(), close() }.
 */
export function createStudioModel({ id, label = 'Model', placement = 'down', clear = () => null, connections, unavailable = () => [], unread = () => false, onRetry, get, set, onSetup }) {
  const catalogs = new Map();  // connection id -> its model list (a promise), read once per page
  const efforts = new Map();   // connection id | model id -> { levels, defaultEffort, modelName }
  let options = {};
  const catalogOf = c => {
    if (!catalogs.has(c.id)) catalogs.set(c.id, api(`/api/models/${c.id}/catalog`, { toast: false }).then(list => list || [], () => []));
    return catalogs.get(c.id);
  };
  const current = () => connections().find(c => c.id === get()?.endpoint_id);
  const chosenOf = c => (c.id === get()?.endpoint_id ? get().model || c.model || '' : '');
  const key = c => `${c.id}|${c.id === get()?.endpoint_id ? get().model || '' : ''}`;
  const groups = every => Promise.all(connections().map(async c => {
    const here = c.id === get()?.endpoint_id;
    const chosen = chosenOf(c);
    const catalog = await catalogOf(c);
    const items = catalog.length
      ? (every ? catalog : newestPerFamily(catalog, chosen)).map(m => ({ key: `${c.id}:${m.id}`, endpointId: c.id, model: m.id,
        name: m.display_name || m.id, mark: c.mark || '', current: here && !!chosen && (m.id === chosen || m.alias === chosen) }))
      : [{ key: c.id, endpointId: c.id, name: c.model || c.name, mark: c.mark || '', current: here }];
    // A model in use that the list does not carry still shows, checked, at the top of its connection.
    if (here && catalog.length && !items.some(item => item.current)) {
      items.unshift({ key: `${c.id}:${chosen || 'default'}`, endpointId: c.id, model: get().model, name: chosen || c.name, mark: c.mark || '', current: true });
    }
    return { label: [c.name, c.sign_in && !String(c.name || '').includes(c.sign_in) ? c.sign_in : ''].filter(Boolean).join(' · '), items };
  }));
  const unreadRows = () => Object.assign([{ label: 'Models', note: 'The models could not be read.' }, { action: true, label: 'Try again', onClick: () => onRetry?.() }], { only: true });
  const button = createModelButton({ id, label, placement, clear,
    onEffort: value => {
      const b = get();
      if (!b) return;
      set({ endpoint_id: b.endpoint_id, ...(b.model ? { model: b.model } : {}), ...(value ? { effort: value } : {}) });
    },
    loadModels: async () => unread() ? unreadRows() : [...await groups(false), ...unavailable().map(c => ({ label: c.name, note: c.tasks.plan_and_edit.why || 'Not available for this work.' }))],
    loadAllModels: async () => (unread() ? unreadRows() : groups(true)),
    // A new model starts at its provider's default effort: levels are per model.
    onPick: async item => { set({ endpoint_id: item.endpointId, ...(item.model ? { model: item.model } : {}) }); await load(); },
    onSetup });

  // The chosen model's name and thinking levels, from its connection's list (as Chats reads them).
  async function load() {
    const c = current();
    if (!c || efforts.has(key(c))) return;
    const at = key(c);
    efforts.set(at, { levels: [] });
    const catalog = await catalogOf(c);
    const chosen = chosenOf(c);
    const known = catalog.find(m => m.id === chosen || m.alias === chosen) || (chosen ? null : catalog[0]);
    efforts.set(at, { levels: known?.supported_efforts || [], defaultEffort: known?.default_effort || '', modelName: known?.display_name || chosen || '' });
    paint();
  }
  // options: { disabled } (a send is running). Repaints from the binding as it is now.
  function paint(next) {
    if (next) options = next;
    const c = current();
    const known = c && efforts.get(key(c));
    button.update({ mark: c?.mark || '', name: c ? (known?.modelName || get()?.model || c.model || c.name) : unread() ? 'Models could not be read' : 'Choose model', levels: known?.levels || [],
      current: get()?.effort || null, defaultEffort: known?.defaultEffort || '', disabled: !!options.disabled,
      setup: !unread() && !connections().length, choose: unread() || (!c && !!connections().length) });
    if (c && !known) load();
  }
  return { wrap: button.wrap, button: button.button, paint, load, close: () => button.close() };
}
