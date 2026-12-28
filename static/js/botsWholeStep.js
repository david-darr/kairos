// "Show all" under a held step: what its question had to shorten, in full and as it is written (services/parked_steps.py
// `whole`), so nobody says yes to code or a message they could not read to the end.
import { h } from './botsUi.js';

export function wholeStep(entries, { open = false, onToggle } = {}) {
  const shown = (entries || []).filter(entry => entry?.value);
  if (!shown.length) return null;
  const label = h('summary', { class: 'rd-press', text: open ? 'Show less' : 'Show all' });
  const box = h('details', { class: 'bots-whole' }, [label, ...shown.flatMap(entry => [
    entry.label ? h('div', { class: 'bots-whole-label', text: entry.label }) : null,
    h('pre', { class: 'bots-whole-text', tabindex: '0', 'aria-label': entry.label || 'The whole question', text: entry.value })])]);
  box.open = open;
  box.addEventListener('toggle', () => { label.textContent = box.open ? 'Show less' : 'Show all'; onToggle?.(box.open); });
  return box;
}
