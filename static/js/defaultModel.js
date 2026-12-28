// What runs when no model was picked (core/default_model.py): GET /api/models and /api/models/choices mark that connection
// with `default`. The pickers name it, and say so when it is an API key, which costs money each time.
export const defaultModel = models => (models || []).find(item => item.default) || null;

// A task or a bot's routine without a pick: `runs` is GET /api/models/tasks-default. It has no id when that is Claude Code signed in
// on this computer, which goes first there and which no connection stands for.
const onItsOwn = runs => (runs?.name && !runs.id ? runs : null);
export const taskDefaultKind = (models, runs) => (onItsOwn(runs) || defaultModel(models))?.kind;
export const taskDefaultName = (models, runs) => (onItsOwn(runs) ? `${runs.name} (default)` : defaultModelName(models));
export const routinesLine = runs => (onItsOwn(runs) ? `Its routines run on ${runs.name}.` : '');

export function defaultModelName(models) {
  const found = defaultModel(models);
  if (!found) return models?.length ? 'Default model' : 'Default model (none connected yet)';
  return `${found.name || found.model || 'Your model'} (default${found.kind === 'api' ? ', API key: costs money each time' : ''})`;
}
