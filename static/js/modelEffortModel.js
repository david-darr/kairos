// The model button's pure parts (2.4.0 prompt bar, Fable's design approved by David 2026-12-15; spec in Kairos Media >
// Desktop and mobile > Designs > Prompt bar). No DOM and no imports, so Node tests load it (scripts/test_model_effort.cjs).

const WORDS = { minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max', ultra: 'Ultra' };
export const effortWord = effort => WORDS[effort] || (effort ? effort[0].toUpperCase() + effort.slice(1) : '');

// A model's family and version from its name: "Opus 5.5" is family "opus" at [5, 5]; "GPT-6.3 Codex" is "gpt codex" at
// [6, 3]; "claude-opus-4-1-20250805" is "claude opus" at [4, 1, 20250805]. A name with no number has version [].
export function familyOf(name) {
  const text = String(name || '').toLowerCase();
  const number = text.match(/\d+(?:[.-]\d+)*/);
  const version = number ? number[0].split(/[.-]/).map(Number) : [];
  const key = text.replace(/\d+(?:[.-]\d+)*/g, ' ').replace(/[^a-z]+/g, ' ').trim();
  return { key: key || text, version };
}

const newer = (a, b) => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? -1, y = b[i] ?? -1;
    if (x !== y) return x > y;
  }
  return false;
};

// The card shows only the newest model of each family (Fable 5.2, Opus 5.5, ...), in the catalog's own order. The model in
// use always stays, even when a newer one of its family exists, so the card can show it checked.
// models: [{ id, display_name }]; currentId: the model in use (its id or alias), or ''.
export function newestPerFamily(models = [], currentId = '') {
  const best = new Map();
  for (const model of models) {
    const { key, version } = familyOf(model.display_name || model.id);
    const held = best.get(key);
    if (!held || newer(version, held.version)) best.set(key, { id: model.id, version });
  }
  const keep = new Set([...best.values()].map(entry => entry.id));
  return models.filter(model => keep.has(model.id) || (currentId && (model.id === currentId || model.alias === currentId)));
}

// Where the slider stands: the chosen level, else the model's default, else the first level. levels: [{ effort }].
export function effortIndex(levels = [], current = null, defaultEffort = '') {
  const list = levels.map(level => level.effort);
  for (const want of [current, defaultEffort]) {
    const at = want ? list.indexOf(want) : -1;
    if (at >= 0) return at;
  }
  return 0;
}

// The level a pointer at x (px from the track's left edge) lands on, for a track `width` px wide with `pad` px of
// room at each end where the first and last dots sit.
export function indexAt(x, width, count, pad = 14) {
  if (count <= 1) return 0;
  const step = (width - pad * 2) / (count - 1);
  return Math.max(0, Math.min(count - 1, Math.round((x - pad) / step)));
}

// The words on the closed button: the model, then the effort in faint text when the model publishes levels.
export function buttonWords({ name = '', levels = [], current = null, defaultEffort = '' } = {}) {
  if (!levels.length) return { name, effort: '' };
  return { name, effort: effortWord(levels[effortIndex(levels, current, defaultEffort)]?.effort) };
}
