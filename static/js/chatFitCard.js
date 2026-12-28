// "This message is too big" over the prompt bar (2.4.0 Token §4, host feature fit_offer). Before a big message goes, the server
// says whether it fits what is left of the chat (POST /api/sessions/{id}/context/fit: estimates, no model call). If not, the card
// offers the ways out: send it in parts, leave some references out, or send it whole anyway. Closing it leaves the words in the
// box; nothing is sent or dropped without a press. While the feature is off the first ask answers 404 and none is made again.
import { api, el } from './api.js';
import { drawnIcon } from './drawnIcons.js';

export const ASK_FROM = 4000;   // characters: a shorter message with nothing attached is never asked about
const WAIT_MS = 2500;           // a slow answer never holds the message back
let off = false;
export const resetFit = () => { off = false; };

export const worthAsking = (text, references) => !off && ((text || '').length >= ASK_FROM || (references || []).length > 0);
const whole = n => Number(n || 0).toLocaleString('en-US');
export const count = n => whole(n >= 10000 ? Math.round(n / 1000) * 1000 : n >= 1000 ? Math.round(n / 100) * 100 : n);
/** Both numbers written the same way; exact when rounding would make them look equal. */
export function sizeLine(needs, room) {
  const say = count(needs) === count(room) ? whole : count;
  return `It needs about ${say(needs)} tokens; about ${say(room)} are left.`;
}
/** What each part says before its own words, so the model waits for the last one. */
export const partText = (text, i, total) => `Part ${i} of ${total}.${i < total ? ' Reply only "Read" and wait for the last part.' : ' That is all of it: answer now.'}\n\n${text}`;

/** The card's words and choices from the server's answer, or null when the message fits or nothing can be said. */
export function fitModel(answer) {
  if (!answer || answer.fits !== false) return null;
  const split = (answer.choices || []).find(c => c.kind === 'split'), pick = (answer.choices || []).find(c => c.kind === 'pick_references');
  const whole = answer.needs_tokens <= answer.capacity_tokens * .7;     // room can be made: older messages are summed up first
  return {
    title: 'This message is too big for what is left in this chat',
    line: sizeLine(answer.needs_tokens, answer.room_tokens),
    parts: split?.parts > 1 && Array.isArray(split.texts) ? split.texts : null,
    references: pick ? { keep: new Set(pick.keep), all: [...pick.keep, ...pick.leave_out] } : null,
    whole: { first: whole, note: whole ? 'Kairos sums up older messages first, to make room.' : 'It is more than this model takes at once, so it may be refused.' },
  };
}

/** Ask the server; null when it fits, is off, is unknown or takes too long. */
export async function askFit(sessionId, text, references, images) {
  if (!worthAsking(text, references)) return null;
  const ask = api(`/api/sessions/${encodeURIComponent(sessionId)}/context/fit`, { method: 'POST', toast: false, body: JSON.stringify({ text, references, images, texts: true }) })
    .catch(error => { if (/^404/.test(error?.message || '')) off = true; return null; });
  return fitModel(await Promise.race([ask, new Promise(resolve => setTimeout(() => resolve(null), WAIT_MS))]));
}

/** Draws the card in `host`. labels: a reference's id -> its name. Resolves to { how: 'parts' | 'references' | 'whole', keep } or null. */
export function fitCard(host, model, labels = {}) {
  return new Promise(resolve => {
    // The caret stays in the box: Enter there asks again, and never presses a button here. Escape closes, and so does changing the
    // words: the parts on offer are cut from the ones that were there.
    const zone = host.parentElement || host, box = document.activeElement;
    const escape = event => { if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); event.stopPropagation(); finish(null); } };
    const edited = event => { if (!host.contains(event.target)) finish(null); };
    const finish = value => {
      zone.removeEventListener('keydown', escape); zone.removeEventListener('input', edited); delete host._cancelFit;
      const held = host.contains(document.activeElement);
      host.replaceChildren(); host.hidden = true; if (!value && held) box?.focus?.(); resolve(value);
    };
    const button = (text, gold, press) => { const node = el('button', { type: 'button', class: `ds-btn${gold ? ' is-gold' : ''}`, text }); node.addEventListener('click', press); return node; };
    const choice = (title, note, control, extra = []) => el('div', { class: 'cfit-row' }, [el('div', { class: 'cfit-text' }, [el('span', { class: 'cfit-name', text: title }), el('span', { class: 'cfit-note', text: note }), ...extra]), control]);
    const rows = [];
    const whole = first => choice('Send it whole', model.whole.note, button('Send whole', first, () => finish({ how: 'whole' })));
    if (model.whole.first) rows.push(whole(true));
    if (model.references) {
      const boxes = model.references.all.map(id => el('input', { type: 'checkbox', value: id, checked: model.references.keep.has(id) }));
      rows.push(choice('Choose what goes with it', 'The ticked ones fit. The rest stays out of this message.', button('Send with these', !rows.length, () => finish({ how: 'references', keep: boxes.filter(b => b.checked).map(b => b.value) })),
        [el('div', { class: 'cfit-refs' }, boxes.map(box => el('label', {}, [box, el('span', { text: labels[box.value] || box.value })])))]));
    }
    if (model.parts) rows.push(choice(`Send it in ${model.parts.length} parts`, 'One after another, each when the last reply is done.', button(`Send ${model.parts.length} parts`, !rows.length, () => finish({ how: 'parts' }))));
    if (!model.whole.first) rows.push(whole(!rows.length));
    const close = el('button', { type: 'button', class: 'cfit-close', 'aria-label': 'Close and keep editing', title: 'Keep editing' });
    close.append(drawnIcon('cross', 14)); close.addEventListener('click', () => finish(null));
    const card = el('section', { class: 'cfit', role: 'group', 'aria-label': model.title }, [el('div', { class: 'cfit-head' }, [el('div', { class: 'cfit-text' }, [el('strong', { text: model.title }), el('span', { class: 'cfit-note', role: 'status', text: model.line })]), close]), ...rows]);
    zone.addEventListener('keydown', escape); zone.addEventListener('input', edited);
    host.replaceChildren(card); host.hidden = false;
    host._cancelFit = () => finish(null);
  });
}
