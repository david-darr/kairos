// The hourly cap on bots made from chats (field report item 28; host feature bot_manage_from_chat): GET and PUT
// /api/bot-manage/cap. Both Bot preferences pages show the same row (capRow, as drawn in Designs/Undrawn screens §5,
// styles ../css/drawn-states.css .ds-cap), and neither does while the feature is off (the read is 404).
import { api, el } from './api.js';
import { drawnMessage } from './drawnIcons.js';

export const CAP_LABEL = 'Bots a chat can make in an hour';

/** The cap as the server has it, or null while the feature is off. */
export const readBotCap = signal => api('/api/bot-manage/cap', { signal, cache: 'no-store', toast: false }).catch(() => null);

/** Save what the field holds. Returns { ok, value, say }: `value` is what the field should show, `say` the line for the person. */
export async function saveBotCap(text, cap, signal) {
  const value = Number(text);
  if (!Number.isInteger(value) || value < cap.min || value > cap.max) return { ok: false, value: cap.cap_per_hour, say: `Choose a whole number from ${cap.min} to ${cap.max}.` };
  try {
    const saved = await api('/api/bot-manage/cap', { method: 'PUT', signal, toast: false, body: JSON.stringify({ cap_per_hour: value }) });
    cap.cap_per_hour = saved.cap_per_hour;
    return { ok: true, value: saved.cap_per_hour, say: 'Saved.' };
  } catch (error) {
    return { ok: false, value: cap.cap_per_hour, say: String(error?.message || '').startsWith('403') ? 'Only an admin can change this.' : 'The limit could not save. Try again.' };
  }
}

/** The row: the label with its range under it, a number field at the right, and its answer right under the field. */
export function capRow(cap, signal, className = '') {
  const field = el('input', { type: 'number', class: 'ds-cap-field', 'aria-label': CAP_LABEL, min: String(cap.min), max: String(cap.max), value: String(cap.cap_per_hour) });
  const row = el('div', { class: `ds-cap${className ? ` ${className}` : ''}` }, [el('label', { class: 'ds-cap-row' }, [
    el('span', { class: 'ds-cap-text' }, [el('span', { class: 'ds-cap-label', text: CAP_LABEL }), el('span', { class: 'ds-cap-range', text: `From ${cap.min} to ${cap.max}` })]),
    field])]);
  const say = (text, kind, icon = kind === 'good' ? 'check' : 'alert') => {
    row.querySelector('.ds-msg')?.remove();
    if (text) row.append(drawnMessage(text, { kind, icon }));
    if (kind === 'bad') field.setAttribute('aria-invalid', 'true'); else field.removeAttribute('aria-invalid');
  };
  if (cap.can_edit === false) { field.disabled = true; say('Only an admin can change this.', '', 'lock'); return row; }
  field.addEventListener('input', () => say(''));
  field.addEventListener('change', async () => {
    const done = await saveBotCap(field.value, cap, signal);
    if (signal?.aborted) return;
    field.value = done.value;
    say(done.say, done.ok ? 'good' : 'bad');
  });
  return row;
}
