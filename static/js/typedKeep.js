// What a person has typed and not saved yet outlives a page that draws itself again (a room's Work and Usage every 15 seconds,
// Settings after any save). A field is known by its data-keep, else its aria-label; a field that still says what the page wrote
// takes the page's new value. scripts/test_window_saved_settings.cjs
const FIELDS = 'input, textarea';
const nameOf = field => field.dataset.keep || field.getAttribute('aria-label') || '';

export function keepTyped() {
  const typed = new Map(), saved = new Map();
  let place = null;
  function take(host) {
    place = null;
    for (const field of host.querySelectorAll(FIELDS)) {
      const name = nameOf(field);
      if (!name) continue;
      if (field.value === field.defaultValue || field.value === saved.get(name)) typed.delete(name); else typed.set(name, field.value);
      if (field === document.activeElement) place = { name, start: field.selectionStart, end: field.selectionEnd };
    }
  }
  function putBack(host) {
    for (const field of host.querySelectorAll(FIELDS)) {
      const name = nameOf(field);
      if (typed.has(name)) field.value = typed.get(name);
      if (!place || place.name !== name) continue;
      field.focus({ preventScroll: true });
      try { if (place.start != null) field.setSelectionRange(place.start, place.end); } catch { /* a number has no caret to set */ }
    }
    place = null; saved.clear();
  }
  return {
    // Before another view takes the place of these fields.
    look: take,
    // Draws with `draw`, which replaces what is in `host` at once, and puts back what was being typed and where.
    around(host, draw) { take(host); draw(); putBack(host); },
    // `text` in this field went to the server: the next drawing shows what is saved, unless the person has typed on since.
    sent(field, text) { const name = nameOf(field); saved.set(name, text); if (typed.get(name) === text) typed.delete(name); },
  };
}
