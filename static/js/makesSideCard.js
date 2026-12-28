// The Makes side card as drawn (2.4.0 Chats item 5B; host feature makes_side_card; GET /api/makes/features `side_card`;
// board "open-doc" and "open-code"): the kind in small gold capitals over the name, "‹ r3 of 3 ›", a button to the message
// that made it, Fill the window and Close; at the foot one line (what is known, Export), what a change may touch ("Only this
// paragraph changes") and the box that asks for it. It arranges the pane's own header (makesPane.js setSided) and sends the
// request as a make_change reference with its scope (core/chat_scope.py checks it).
import { el } from './api.js';
import { makesFeatures, forgetMakesFeatures } from './makesFeatures.js';
import { PIN, exportWords, footWords, kindLine, scopeFor, stepWords } from './makesSideCardModel.js';

export const sideCardOn = () => makesFeatures().then(found => !!found.side_card);
let evictNow = false;
/** Whether hidden apps are let go (host feature makes_evict_hidden; the features answer names `evict_hidden`). */
const askEvict = () => makesFeatures().then(found => { evictNow = !!found.evict_hidden; });
askEvict();
export const evictOn = () => { askEvict(); return evictNow; };   // asked again after a failed read
export function _forgetSideCard() { forgetMakesFeatures(); }

const S = 'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';
const UP = `<svg ${S}><path d="M12 19V5"/><path d="m6 11 6-6 6 6"/></svg>`;

/** One per pane: its foot (`foot`), under every make. */
export function mountSideCard({ foot, sendChange }) {
  const input = el('input', { type: 'text', class: 'msc-input', placeholder: 'Ask for a change…', maxlength: '2000', 'aria-label': 'Ask for a change to this make' });
  const note = el('span', { class: 'msc-note-words', role: 'status' });
  const pin = el('span', { class: 'msc-pin', hidden: true }); pin.innerHTML = PIN;
  const known = el('span', { class: 'msc-known' });
  const exportLink = el('a', { class: 'msc-export', text: 'Export' });
  // The board gives a document no second row, so its source (and Copy there) is one press away here.
  const source = el('button', { type: 'button', class: 'msc-source', text: 'Source', hidden: true, onclick: () => state?.onSource?.() });
  const line = el('div', { class: 'msc-foot' }, [known, source, exportLink]);
  const send = el('button', { type: 'button', class: 'msc-send', 'aria-label': 'Send this change', title: 'Send', onclick: () => submit() });
  send.innerHTML = UP;
  const box = el('div', { class: 'msc-box' }, [line, el('div', { class: 'msc-note' }, [pin, note]), el('div', { class: 'msc-row' }, [input, send])]);
  box.hidden = true;
  foot.append(box);
  let state = null;
  // The words typed for each made thing stay its own while another one shows.
  const typed = new Map(), keyOf = make => (make ? make.item?.design_id || make.id : null);
  function showFor(make) {
    const from = keyOf(state), to = keyOf(make);
    if (from === to) return;
    if (from) { if (input.value) typed.set(from, input.value); else typed.delete(from); }
    input.value = typed.get(to) || '';
  }
  async function submit() {
    const words = input.value.trim();
    if (!words || !state) return;
    const make = state;
    if (await sendChange?.({ words, scope: make.pick.scope, make })) { if (keyOf(state) === keyOf(make)) input.value = ''; typed.delete(keyOf(make)); make.sent?.(); }
  }
  input.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); submit(); } });
  return {
    box,
    /** `make`: { id, type, kind, name, n, latest, text, download, onSource }; `pick`: what the person pointed at (paragraph lines, a layer, a run).
     *  `boxOnly`: a design, whose header and Export are its own: only the change box, for the layer that is selected. */
    update(make, pick = {}) {
      showFor(make);
      if (!make) { box.hidden = true; state = null; return; }
      const found = scopeFor(make.kind, pick);
      state = { ...make, pick: found };
      box.hidden = false; line.hidden = !!make.boxOnly; pin.hidden = !found.pin;
      if (note.textContent !== found.note) note.textContent = found.note;
      input.placeholder = found.ask;
      if (make.boxOnly) return null;
      known.textContent = footWords(make.kind, make.text);
      source.hidden = !make.onSource; exportLink.hidden = !make.download?.href;
      if (make.download?.href) { exportLink.href = make.download.href; exportLink.setAttribute('download', make.download.filename || ''); }
      exportLink.textContent = exportWords(make.kind, make.n);
      return stepWords(make.n, make.latest, make.kind);
    },
  };
}
/** The small gold line over the name in a make's own header. */
export function kindOver(tab, type) {
  const title = tab.header.querySelector('.makes-title');
  let line = title.querySelector('.msc-kind');
  if (!type) { line?.remove(); return; }
  if (!line) { line = el('span', { class: 'msc-kind' }); title.prepend(line); }
  line.textContent = kindLine(type);
}
