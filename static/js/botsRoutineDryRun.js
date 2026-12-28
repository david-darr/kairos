// "Try it first" on a routine's sheet (host feature routine_dry_run): the person gives a sample for each {slot} in the
// instructions, and the routine is checked without any model call: the filled-in prompt, what it would have to ask first for
// and anything missing. A clean try of the current instructions is what lets its schedule turn on
// (POST /api/bot-routines/{id}/dry-run). Returns a node, or null where this Kairos does not have the feature.
import { api } from './api.js';
import { h } from './botsChatPage.js';
import { workFeatures } from './botsRoomWork.js';
import { slotsOf } from './botsRoomWorkModel.js';

const enc = encodeURIComponent;

export async function dryRunCard(routine, onDone = () => {}) {
  if (!(await workFeatures()).routine_dry_run) return null;
  const slots = slotsOf(routine.prompt);
  const inputs = slots.map(name => h('input', { type: 'text', 'data-slot': name, 'aria-label': `Sample for ${name}`, placeholder: `Sample for ${name}` }));
  const result = h('div', { class: 'bv-dry-result', role: 'status' });
  const run = h('button', { type: 'button', class: 'bv-btn rd-press', 'data-action': 'dry-run', text: 'Try with samples',
    onclick: async () => {
      run.disabled = true;
      const samples = Object.fromEntries(inputs.map(input => [input.dataset.slot, input.value.trim()]).filter(([, v]) => v));
      const out = await api(`/api/bot-routines/${enc(routine.id)}/dry-run`, { method: 'POST', body: JSON.stringify({ samples }), toast: false }).catch(() => null);
      run.disabled = false;
      if (!out) { result.replaceChildren(h('p', { class: 'bv-faint', text: 'The try did not run.' })); return; }
      result.replaceChildren(...[
        h('p', { class: 'bv-fact', text: out.ok ? 'Looks right. Nothing was sent and no model was asked.' : 'Not ready yet' }),
        out.prompt ? h('p', { class: 'bv-dry-prompt', text: out.prompt }) : null,
        ...(out.problems || []).map(p => h('p', { class: 'bv-faint', text: `${p.what}: ${p.why}` }))].filter(Boolean));
      onDone(out);
    } });
  return h('section', { class: 'bv-dry', 'aria-label': 'Try this routine first' }, [h('strong', { text: 'Try it first' }), ...inputs, run, result]);
}
