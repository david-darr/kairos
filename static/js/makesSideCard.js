// The Makes side card as drawn (2.4.0 Chats item 5B; host feature makes_side_card, off; GET /api/makes/features `side_card`):
// the kind and name in the header ("DOCUMENT · Q3 plan"), the step control as "‹ r3 of 3 ›", "Go to the message that made it",
// and a change box that says what a change may touch ("Only this paragraph changes"). It adds to the pane's own header
// (makesPane.js) and sends the request as a make_change reference with its scope (core/chat_scope.py checks it).
import { api, el } from './api.js';
import { headerLine, stepWords, scopeFor } from './makesSideCardModel.js';

let featureRead = null;
export const sideCardOn = () => (featureRead ||= api('/api/makes/features', { toast: false }).then(found => !!found?.side_card, () => false));
let evictRead = null;
let evictNow = false;
/** Whether hidden apps are let go (host feature makes_evict_hidden; the features answer names `evict_hidden`). */
evictRead ||= api('/api/makes/features', { toast: false }).then(found => { evictNow = !!found?.evict_hidden; }, () => {});
export const evictOn = () => evictNow;
export function _forgetSideCard() { featureRead = null; }

/** One strip per pane, under the controls: header line, Go to the message, and the change box. */
export function mountSideCard({ host, goToMessage, sendChange, textOf }) {
  const title = el('span', { class: 'msc-title' });
  const go = el('button', { type: 'button', class: 'msc-go', text: 'Go to the message that made it', onclick: () => goToMessage?.() });
  const head = el('div', { class: 'msc-head' }, [title, go]);
  const input = el('input', { type: 'text', class: 'msc-input', placeholder: 'Ask for a change', maxlength: '2000', 'aria-label': 'Ask for a change to this make' });
  const chip = el('span', { class: 'msc-chip', hidden: true });
  const note = el('span', { class: 'msc-note', role: 'status' });
  const send = el('button', { type: 'button', class: 'msc-send', text: 'Send', onclick: () => submit() });
  const box = el('div', { class: 'msc-box' }, [el('span', { class: 'msc-row' }, [chip, input, send]), note]);
  const root = el('div', { class: 'makes-side-card', hidden: true }, [head, box]);
  host.append(root);
  let state = null;
  async function submit() {
    const words = input.value.trim();
    if (!words || !state) return;
    if (await sendChange?.({ words, scope: state.pick.scope, make: state })) input.value = '';
  }
  input.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); submit(); } });
  return {
    root,
    /** `make`: { id, type, name, n, latest }; `pick`: what the person pointed at (paragraph lines, a layer, shots, a run). */
    update(make, pick = {}) {
      if (!make) { root.hidden = true; state = null; return; }
      const kind = make.kind;
      const found = scopeFor(kind, pick);
      state = { ...make, pick: found };
      root.hidden = false; title.textContent = headerLine(make.type, make.name);
      chip.hidden = !found.chip; chip.textContent = found.chip; note.textContent = found.note;
      return stepWords(make.n, make.latest);
    },
  };
}
