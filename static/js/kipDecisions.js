// Kip's decision cards (host feature kip_contact_intents; GET /api/front-desk/decisions, POST .../decisions/{id}), as drawn
// in Designs/Undrawn screens §2: before Kip sends a private text or places the one urgent call, the person sees what would
// go, to whom and what it does, and approves or declines. Approving sends back the preview and recipients that were on
// screen, so the server can refuse a card whose content changed. A contact's name is shown beside its number, from the
// server's `names`; the number always shows. Nothing here sends anything itself. Shown first in Today.
// Styles: ../css/drawn-states.css (.kt-ask).
import { h } from './botsUi.js';
import { drawnIcon, drawnMessage } from './drawnIcons.js';

/** The cards still waiting: open and not past their time (seconds). */
export const openDecisions = (items, now) => (Array.isArray(items) ? items : []).filter(item => item?.state === 'open' && !(Number(item.expires_at) <= now));

/** What the card says after the server answered. */
export function decisionResult(found) {
  if (found?.ok) return found.state === 'declined' ? 'Declined. Nothing was sent.' : 'Approved.';
  const why = found?.reason;
  if (why === 'expired') return 'This card ran out of time. Nothing was sent.';
  if (why === 'changed' || why === 'recipients_changed' || why === 'stale') return 'It changed since you saw it, so it needs a fresh look. Nothing was sent.';
  if (why === 'approved' || why === 'used') return 'This was already approved.';
  if (why === 'declined') return 'This was already declined.';
  return 'This card is no longer open. Nothing was sent.';
}

/** How a settled card's result is marked. */
export function decisionMark(found) {
  if (found?.ok) return found.state === 'declined' ? 'cross' : 'check';
  if (found?.reason === 'expired') return 'clock';
  return ['changed', 'recipients_changed', 'stale'].includes(found?.reason) ? 'again' : 'alert';
}

/** "To Sam Ortiz · +1 555 0100": who it goes to. A number never breaks across lines, and always shows. */
export function recipientLine(recipients, names = {}) {
  const list = (Array.isArray(recipients) ? recipients : []).map(String);
  if (!list.length) return '';
  return `To ${list.map(value => {
    if (/^(you|me|owner)$/i.test(value)) return 'you';
    const number = value.replace(/ /g, '\u00a0');
    return Object.hasOwn(names, value) ? `${names[value]} \u00b7\u00a0${number}` : number;
  }).join(', ')}`;
}

/** "Until 9:41 tomorrow": when the card runs out. `now` and `expires` are seconds. */
export function untilLine(expires, now) {
  if (!Number(expires)) return '';
  const at = new Date(expires * 1000), today = new Date(now * 1000);
  const day = value => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const ahead = Math.round((day(at) - day(today)) / 86400000);
  const time = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return `Until ${time}${ahead <= 0 ? '' : ahead === 1 ? ' tomorrow' : ` ${at.toLocaleDateString([], { weekday: 'long' })}`}`;
}

export function decisionCard(item, { send, names = {}, now = Date.now() / 1000 }) {
  const recipients = Array.isArray(item.recipients) ? item.recipients : [];
  const effects = Array.isArray(item.effects) ? item.effects : [];
  // The card data has no "text or call" field: the icon follows what the card says it does, and is left out if unsure.
  const does = effects.join(' ');
  const kind = /\b(calls?|rings?)\b/i.test(does) ? 'call' : /\b(texts?|messages?)\b/i.test(does) ? 'text' : '';
  const approve = h('button', { type: 'button', class: 'ds-btn is-gold', text: 'Approve' });
  const decline = h('button', { type: 'button', class: 'ds-btn', text: 'Decline' });
  const foot = h('div', { class: 'kt-ask-foot' }, [h('span', { class: 'kt-ask-until', text: untilLine(item.expires_at, now) }),
    h('span', { class: 'kt-ask-actions' }, [decline, approve])]);
  const card = h('article', { class: 'kt-ask', 'data-decision-id': item.id, 'aria-label': item.title }, [
    h('div', { class: 'kt-ask-head' }, [kind ? drawnIcon(kind, 14) : null, h('div', { class: 'kt-ask-who' }, [
      h('h4', { class: 'kt-ask-title', text: item.title }),
      recipients.length ? h('p', { class: 'kt-ask-to', text: recipientLine(recipients, names) }) : null])]),
    h('div', { class: 'kt-ask-preview', tabindex: '0', text: item.preview }),
    effects.length ? h('ul', { class: 'kt-ask-effects' }, effects.map(text => h('li', { text }))) : null,
    foot]);
  const say = (text, kind, icon) => {
    card.querySelector('.kt-ask-result')?.remove();
    const line = drawnMessage(text, { kind, icon, role: kind === 'bad' ? 'alert' : 'status' });
    line.classList.add('kt-ask-result');
    return line;
  };
  const act = async yes => {
    approve.disabled = decline.disabled = true;
    card.querySelector('.kt-ask-result')?.remove();
    try {
      const found = await send(item.id, { approve: yes, preview: item.preview, recipients });
      const line = say(decisionResult(found), '', decisionMark(found));
      if (found?.ok && found.state !== 'declined') line.classList.add('is-approved');
      card.classList.add('is-settled'); card.append(line);
    } catch (error) {
      approve.disabled = decline.disabled = false;
      foot.before(say(String(error?.message || '').replace(/^\d+:\s*/, '') || 'That did not work. Try again.', 'bad', 'alert'));
    }
  };
  approve.onclick = () => act(true);
  decline.onclick = () => act(false);
  return card;
}
